import type { PoolClient } from 'pg';
import {
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  keccak256,
  parseAbi,
  parseAbiItem,
  toEventSelector,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type TransactionSerializable
} from 'viem';
import { randomUUID } from 'node:crypto';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import {
  decryptDelegatedMaterial,
  type EncryptedEnvelope
} from '../delegation/crypto.js';
import { inTransaction, database } from '../database/client.js';
import type { TransactionOrigin } from '../database/transaction-origin.js';
import { opSepoliaClient } from '../blockchain/client.js';
import {
  calculateIdrTax,
  idrToUsdcAtomic,
  loadTaxConfig,
  parseHistoryLimit,
  parseIdrAmount,
  usdcAtomicToIdr
} from './amounts.js';
import { resolveTreasuryAddress } from './treasury.js';
import { requirePublishedUsdcSnapshot } from '../rates/tokocrypto.js';

const transferEvent = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)'
);
const transferTopic = toEventSelector(transferEvent);
const erc20Abi = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)'
]);
const maxPostgresBigint = 9_223_372_036_854_775_807n;
const usdcAddress = getAddress(
  INDORAXX_CONFIG.network.usdcContractAddress
);
const sellIntentLifetimeMs = 30 * 60 * 1000;
const sellIntentRecoveryGraceMs = 24 * 60 * 60 * 1000;
const maxSellIntentLogScanBlocks = 500n;

type ConversionDirection =
  | 'IDR_TO_USDC'
  | 'USDC_TO_IDR';
type ConversionStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';
type ConversionTaxType = 'PPH22_FINAL' | 'PPN';

const conversionTaxConfig = loadTaxConfig();

interface DelegatedKeyShare {
  secretShare: string;
  pubkey: object | Uint8Array;
}

interface DynamicDelegatedSdk {
  createDelegatedEvmWalletClient(config: {
    environmentId: string;
    apiKey: string;
  }): object;
  delegatedSignTransaction(
    client: object,
    params: {
      walletId: string;
      walletApiKey: string;
      keyShare: DelegatedKeyShare;
      transaction: TransactionSerializable;
    }
  ): Promise<string>;
}

interface ConversionRow {
  id: string;
  account_id: string;
  origin: TransactionOrigin;
  direction: ConversionDirection;
  idr_amount: string | null;
  usdc_amount_atomic: string | null;
  rate_snapshot: string;
  tax_amount_idr: string;
  tax_rate_bps: number;
  tax_type: ConversionTaxType | null;
  status: ConversionStatus;
  source_tx_hash: string | null;
  payout_tx_hash: string | null;
  idempotency_key: string;
  expected_usdc_amount_atomic?: string | null;
  sell_intent_expires_at?: Date | null;
  sell_intent_snapshot_at?: string | null;
  sell_intent_created_block?: string | null;
  sell_intent_scanned_block?: string | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface ConversionAccount {
  id: string;
  embedded_wallet_address: string;
}

interface UnlinkedSellIntentRow extends ConversionRow {
  embedded_wallet_address: string;
}

interface WalletBalanceRow {
  account_id: string;
  id: string;
  available_balance: string;
  reserved_balance: string;
}

export interface ConversionResponse {
  id: string;
  origin: TransactionOrigin;
  direction: ConversionDirection;
  idrAmount: string | null;
  usdcAmountAtomic: string | null;
  rateSnapshot: string;
  rateSnapshotAt: string | null;
  taxAmountIdr: string;
  taxRateBps: number;
  taxType: string | null;
  status: ConversionStatus;
  sourceTransactionHash: string | null;
  payoutTransactionHash: string | null;
  expectedUsdcAmountAtomic: string | null;
  sellIntentExpiresAt: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export class ConversionError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 | 503
  ) {
    super(message);
    this.name = 'ConversionError';
  }
}

function isRecord(
  value: unknown
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

const TREASURY_CACHE_TTL_MS = 60_000;
let cachedTreasuryOwner: {
  dynamicUserId: string;
  address: string;
  expiresAt: number;
} | null = null;

async function getOwnerWalletAddress(
  ownerDynamicUserId: string
): Promise<string | null> {
  if (
    cachedTreasuryOwner &&
    cachedTreasuryOwner.dynamicUserId === ownerDynamicUserId &&
    Date.now() < cachedTreasuryOwner.expiresAt
  ) {
    return cachedTreasuryOwner.address;
  }

  const ownerResult = await database.query<{
    embedded_wallet_address: string;
  }>(
    `
      SELECT embedded_wallet_address
      FROM accounts
      WHERE dynamic_user_id = $1
        AND role = 'OWNER'
    `,
    [ownerDynamicUserId]
  );

  const address = ownerResult.rows[0]?.embedded_wallet_address ?? null;
  if (address) {
    cachedTreasuryOwner = {
      dynamicUserId: ownerDynamicUserId,
      address,
      expiresAt: Date.now() + TREASURY_CACHE_TTL_MS
    };
  }

  return address;
}

async function getTreasuryAddress(): Promise<Address> {
  const ownerDynamicUserId =
    process.env.OWNER_DYNAMIC_USER_ID?.trim();

  if (!ownerDynamicUserId) {
    throw new ConversionError(
      'Treasury wallet is not configured',
      503
    );
  }

  const ownerWalletAddress = await getOwnerWalletAddress(ownerDynamicUserId);
  const treasuryAddress = resolveTreasuryAddress(
    process.env.TREASURY_WALLET_ADDRESS,
    ownerWalletAddress
  );

  if (!treasuryAddress) {
    throw new ConversionError(
      'Treasury wallet is not configured for the canonical owner',
      503
    );
  }

  return treasuryAddress;
}

export async function getPublicConversionConfig(): Promise<{
  treasuryWalletAddress: string | null;
  buyTaxBps: number;
  sellTaxBps: number;
}> {
  const ownerDynamicUserId =
    process.env.OWNER_DYNAMIC_USER_ID?.trim();

  if (!ownerDynamicUserId) {
    return {
      treasuryWalletAddress: null,
      buyTaxBps: conversionTaxConfig.buyTaxBps,
      sellTaxBps: conversionTaxConfig.sellTaxBps
    };
  }

  const ownerWalletAddress = await getOwnerWalletAddress(ownerDynamicUserId);

  return {
    treasuryWalletAddress: resolveTreasuryAddress(
      process.env.TREASURY_WALLET_ADDRESS,
      ownerWalletAddress
    ),
    buyTaxBps: conversionTaxConfig.buyTaxBps,
    sellTaxBps: conversionTaxConfig.sellTaxBps
  };
}

function requireTransactionHash(value: unknown): Hex {
  if (
    typeof value !== 'string' ||
    !/^0x[0-9a-fA-F]{64}$/.test(value)
  ) {
    throw new ConversionError(
      'A valid transaction hash is required',
      400
    );
  }

  return value.toLowerCase() as Hex;
}

function toResponse(row: ConversionRow): ConversionResponse {
  return {
    id: row.id,
    origin: row.origin,
    direction: row.direction,
    idrAmount: row.idr_amount,
    usdcAmountAtomic: row.usdc_amount_atomic,
    rateSnapshot: row.rate_snapshot,
    rateSnapshotAt:
      row.sell_intent_snapshot_at ?? null,
    taxAmountIdr: row.tax_amount_idr ?? '0',
    taxRateBps:
      row.tax_rate_bps !== undefined &&
      row.tax_rate_bps !== null &&
      Number.isSafeInteger(Number(row.tax_rate_bps))
        ? Number(row.tax_rate_bps)
        : 0,
    taxType: row.tax_type ?? null,
    status: row.status,
    sourceTransactionHash: row.source_tx_hash,
    payoutTransactionHash: row.payout_tx_hash,
    expectedUsdcAmountAtomic:
      row.expected_usdc_amount_atomic ?? null,
    sellIntentExpiresAt:
      row.sell_intent_expires_at?.toISOString() ?? null,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null
  };
}

function isDelegatedKeyShare(
  value: unknown
): value is DelegatedKeyShare {
  if (!isRecord(value) || typeof value.secretShare !== 'string') {
    return false;
  }

  return (
    isRecord(value.pubkey) ||
    value.pubkey instanceof Uint8Array
  );
}

function isDynamicDelegatedSdk(
  value: unknown
): value is DynamicDelegatedSdk {
  return (
    isRecord(value) &&
    typeof value.createDelegatedEvmWalletClient === 'function' &&
    typeof value.delegatedSignTransaction === 'function'
  );
}

async function loadDynamicDelegatedSdk(): Promise<DynamicDelegatedSdk> {
  const module: unknown = await import(
    '@dynamic-labs-wallet/node-evm'
  );

  if (!isDynamicDelegatedSdk(module)) {
    throw new Error(
      'Dynamic delegated EVM signing SDK exports are unavailable'
    );
  }

  return module;
}

async function findAccount(
  dynamicUserId: string
): Promise<ConversionAccount> {
  const result = await database.query<ConversionAccount>(
    `
      SELECT id, embedded_wallet_address
      FROM accounts
      WHERE dynamic_user_id = $1
    `,
    [dynamicUserId]
  );

  const account = result.rows[0];

  if (!account) {
    throw new ConversionError(
      'Synchronize your wallet before converting funds',
      409
    );
  }

  return account;
}

async function findConversion(
  dynamicUserId: string,
  conversionId: string
): Promise<{ conversion: ConversionRow; walletAddress: string }> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      conversionId
    )
  ) {
    throw new ConversionError(
      'Invalid conversion ID',
      400
    );
  }

  const result = await database.query<
    ConversionRow & { embedded_wallet_address: string }
  >(
    `
      SELECT c.*, a.embedded_wallet_address
      FROM conversions c
      JOIN accounts a ON a.id = c.account_id
      WHERE c.id = $1 AND a.dynamic_user_id = $2
    `,
    [conversionId, dynamicUserId]
  );

  const row = result.rows[0];

  if (!row) {
    throw new ConversionError(
      'Conversion not found',
      404
    );
  }

  const { embedded_wallet_address: walletAddress, ...conversion } = row;
  return { conversion, walletAddress };
}

async function getReceipt(hash: Hex) {
  try {
    return await opSepoliaClient.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) {
      return null;
    }

    throw error;
  }
}

function findMatchingTransfers(
  receipt: Awaited<
    ReturnType<typeof opSepoliaClient.getTransactionReceipt>
  >,
  fromAddress: string,
  toAddress: string
): bigint[] {
  return receipt.logs.flatMap((log) => {
    if (
      log.address.toLowerCase() !== usdcAddress.toLowerCase() ||
      log.topics[0]?.toLowerCase() !== transferTopic.toLowerCase()
    ) {
      return [];
    }

    const decoded = decodeEventLog({
      abi: [transferEvent],
      data: log.data,
      topics: log.topics
    });

    if (
      decoded.eventName !== 'Transfer' ||
      decoded.args.from.toLowerCase() !== fromAddress.toLowerCase() ||
      decoded.args.to.toLowerCase() !== toAddress.toLowerCase()
    ) {
      return [];
    }

    return [decoded.args.value];
  });
}

function markSellFailed(
  conversionId: string,
  failureReason: string
): Promise<void> {
  return database.query(
    `
      UPDATE conversions
      SET
        status = 'FAILED',
        failure_reason = $2,
        updated_at = NOW()
      WHERE id = $1 AND status = 'PENDING'
    `,
    [conversionId, failureReason]
  ).then(() => undefined);
}

async function settleSell(
  conversionId: string
): Promise<ConversionRow> {
  return inTransaction(async (client) => {
    const result = await client.query<ConversionRow>(
      'SELECT * FROM conversions WHERE id = $1 FOR UPDATE',
      [conversionId]
    );
    const conversion = result.rows[0];

    if (!conversion || conversion.status !== 'PENDING') {
      if (!conversion) {
        throw new ConversionError('Conversion not found', 404);
      }

      return conversion;
    }

    if (
      conversion.idr_amount === null ||
      conversion.usdc_amount_atomic === null
    ) {
      return conversion;
    }

    const ownerDynamicUserId =
      process.env.OWNER_DYNAMIC_USER_ID?.trim();

    if (!ownerDynamicUserId) {
      return conversion;
    }

    const ownerResult = await client.query<{ id: string }>(
      'SELECT id FROM accounts WHERE dynamic_user_id = $1 AND role = $2',
      [ownerDynamicUserId, 'OWNER']
    );
    const ownerAccountId = ownerResult.rows[0]?.id;

    if (!ownerAccountId || ownerAccountId === conversion.account_id) {
      return conversion;
    }

    const walletResult = await client.query<WalletBalanceRow>(
      `
        SELECT account_id, id, available_balance, reserved_balance
        FROM idr_wallets
        WHERE account_id = ANY($1::uuid[])
        ORDER BY account_id
        FOR UPDATE
      `,
      [[ownerAccountId, conversion.account_id]]
    );
    const wallets = new Map(
      walletResult.rows.map((wallet) => [
        wallet.account_id,
        wallet
      ])
    );
    const ownerWallet = wallets.get(ownerAccountId);
    const userWallet = wallets.get(conversion.account_id);

    if (!ownerWallet || !userWallet) {
      return conversion;
    }

    const grossIdr = BigInt(conversion.idr_amount);
    const taxRateBps = conversionTaxConfig.sellTaxBps;
    const { taxAmountIdr } = calculateIdrTax(grossIdr, taxRateBps);
    const taxType: ConversionTaxType | null =
      taxRateBps > 0 ? 'PPH22_FINAL' : null;
    const ownerAvailable = BigInt(ownerWallet.available_balance);
    const userAvailable = BigInt(userWallet.available_balance);

    if (
      ownerAvailable < grossIdr ||
      userAvailable + grossIdr > maxPostgresBigint
    ) {
      return conversion;
    }

    // Flow 2: principal conversion (gross IDR)
    const ownerAvailableAfterPrincipal = ownerAvailable - grossIdr;
    const userAvailableAfterPrincipal = userAvailable + grossIdr;

    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = available_balance - $2, updated_at = NOW()
        WHERE id = $1
      `,
      [ownerWallet.id, grossIdr.toString()]
    );
    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = available_balance + $2, updated_at = NOW()
        WHERE id = $1
      `,
      [userWallet.id, grossIdr.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id, conversion_id, entry_type, amount,
          available_balance_after, reserved_balance_after, reference_key
        )
        VALUES
          ($1, $2, 'DEBIT', $3, $4, $5, $6),
          ($7, $2, 'CREDIT', $3, $8, $9, $10)
      `,
      [
        ownerWallet.id,
        conversion.id,
        grossIdr.toString(),
        ownerAvailableAfterPrincipal.toString(),
        ownerWallet.reserved_balance,
        `conversion:${conversion.id}:owner-debit`,
        userWallet.id,
        userAvailableAfterPrincipal.toString(),
        userWallet.reserved_balance,
        `conversion:${conversion.id}:user-credit`
      ]
    );

    // Flow 1: tax (user DEBIT -> OWNER CREDIT), separated from principal flow
    if (taxAmountIdr > 0n) {
      // shortcut: tax held in OWNER wallet, move to a TAX_PAYABLE wallet before real remittance
      const userAvailableAfterTax =
        userAvailableAfterPrincipal - taxAmountIdr;
      const ownerAvailableAfterTax =
        ownerAvailableAfterPrincipal + taxAmountIdr;

      await client.query(
        `
          UPDATE idr_wallets
          SET available_balance = available_balance - $2, updated_at = NOW()
          WHERE id = $1
        `,
        [userWallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          UPDATE idr_wallets
          SET available_balance = available_balance + $2, updated_at = NOW()
          WHERE id = $1
        `,
        [ownerWallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          INSERT INTO idr_ledger_entries (
            wallet_id, conversion_id, entry_type, amount,
            available_balance_after, reserved_balance_after, reference_key
          )
          VALUES
            ($1, $2, 'DEBIT', $3, $4, $5, $6),
            ($7, $2, 'CREDIT', $3, $8, $9, $10)
        `,
        [
          userWallet.id,
          conversion.id,
          taxAmountIdr.toString(),
          userAvailableAfterTax.toString(),
          userWallet.reserved_balance,
          `conversion:${conversion.id}:tax-user-debit`,
          ownerWallet.id,
          ownerAvailableAfterTax.toString(),
          ownerWallet.reserved_balance,
          `conversion:${conversion.id}:tax-owner-credit`
        ]
      );
    }

    const updated = await client.query<ConversionRow>(
      `
        UPDATE conversions
        SET status = 'COMPLETED', failure_reason = NULL,
            tax_amount_idr = $2, tax_rate_bps = $3, tax_type = $4,
            completed_at = NOW(), updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [conversion.id, taxAmountIdr.toString(), taxRateBps, taxType]
    );

    return updated.rows[0];
  });
}

async function reconcileSell(
  conversion: ConversionRow,
  accountWalletAddress: string
): Promise<ConversionRow> {
  if (
    conversion.status !== 'PENDING' ||
    !conversion.source_tx_hash
  ) {
    return conversion;
  }

  if (
    conversion.idr_amount !== null &&
    conversion.usdc_amount_atomic !== null
  ) {
    return settleSell(conversion.id);
  }

  const receipt = await getReceipt(
    conversion.source_tx_hash as Hex
  );

  if (!receipt) {
    return conversion;
  }

  if (receipt.status !== 'success') {
    await markSellFailed(
      conversion.id,
      'The USDC transfer transaction reverted'
    );
    return findConversionById(conversion.id);
  }

  const transfers = findMatchingTransfers(
    receipt,
    accountWalletAddress,
    await getTreasuryAddress()
  );

  const expectedAmount =
    conversion.expected_usdc_amount_atomic === null ||
    conversion.expected_usdc_amount_atomic === undefined
      ? null
      : BigInt(conversion.expected_usdc_amount_atomic);
  if (
    transfers.length !== 1 ||
    transfers[0] <= 0n ||
    (expectedAmount !== null && transfers[0] !== expectedAmount)
  ) {
    await markSellFailed(
      conversion.id,
      'The USDC transfer does not match the amount in the sell intent'
    );
    return findConversionById(conversion.id);
  }

  const usdcAmount = transfers[0];
  const idrAmount = usdcAtomicToIdr(
    usdcAmount,
    BigInt(conversion.rate_snapshot)
  );

  if (idrAmount <= 0n || idrAmount > maxPostgresBigint) {
    await markSellFailed(
      conversion.id,
      'The USDC transfer amount is outside the supported IDR range'
    );
    return findConversionById(conversion.id);
  }

  const updated = await database.query<ConversionRow>(
    `
      UPDATE conversions
      SET idr_amount = $2, usdc_amount_atomic = $3, updated_at = NOW()
      WHERE id = $1 AND status = 'PENDING'
      RETURNING *
    `,
    [
      conversion.id,
      idrAmount.toString(),
      usdcAmount.toString()
    ]
  );
  const verifiedConversion = updated.rows[0];

  return verifiedConversion
    ? settleSell(verifiedConversion.id)
    : findConversionById(conversion.id);
}

async function scanSellIntentForTransfer(
  intent: UnlinkedSellIntentRow,
  safeHead: bigint,
  treasuryAddress: Address
): Promise<void> {
  const scannedBlock = BigInt(
    intent.sell_intent_scanned_block ?? '0'
  );
  const fromBlock = scannedBlock + 1n;
  const toBlock =
    fromBlock > safeHead
      ? safeHead
      : fromBlock + maxSellIntentLogScanBlocks - 1n > safeHead
        ? safeHead
        : fromBlock + maxSellIntentLogScanBlocks - 1n;

  if (fromBlock <= toBlock) {
    const logs = await opSepoliaClient.getLogs({
      address: usdcAddress,
      event: transferEvent,
      args: {
        from: getAddress(intent.embedded_wallet_address),
        to: treasuryAddress
      },
      fromBlock,
      toBlock
    });
    const createdAt = intent.created_at.getTime();
    const expiresAt =
      intent.sell_intent_expires_at?.getTime() ?? createdAt;
    const recoverUntil = expiresAt + sellIntentRecoveryGraceMs;
    const candidates = logs.filter(
      (log) =>
        log.args.value !== undefined &&
        log.args.value > 0n &&
        log.transactionHash !== null
    );
    const timestampByBlock = new Map<bigint, number>();
    const eligibleCandidates = [];

    for (const log of candidates) {
      if (log.blockNumber === null || log.transactionHash === null) {
        continue;
      }

      let blockTimestamp = timestampByBlock.get(log.blockNumber);
      if (blockTimestamp === undefined) {
        const block = await opSepoliaClient.getBlock({
          blockNumber: log.blockNumber
        });
        blockTimestamp = Number(block.timestamp) * 1000;
        timestampByBlock.set(log.blockNumber, blockTimestamp);
      }

      if (
        blockTimestamp >= createdAt &&
        blockTimestamp <= recoverUntil
      ) {
        const laterIntent = await database.query<{ exists: boolean }>(
          `
            SELECT EXISTS (
              SELECT 1
              FROM conversions newer
              WHERE newer.account_id = $1
                AND newer.origin = $2
                AND newer.direction = 'USDC_TO_IDR'
                AND newer.id <> $3
                AND newer.sell_intent_expires_at IS NOT NULL
                AND newer.created_at > $4
                AND newer.created_at <= $5
            ) AS exists
          `,
          [
            intent.account_id,
            intent.origin,
            intent.id,
            intent.created_at,
            new Date(blockTimestamp)
          ]
        );
        if (!laterIntent.rows[0]?.exists) {
          eligibleCandidates.push(log);
        }
      }
    }

    eligibleCandidates.sort((left, right) => {
      if (left.blockNumber !== right.blockNumber) {
        return left.blockNumber < right.blockNumber ? -1 : 1;
      }
      if (left.transactionIndex !== right.transactionIndex) {
        return left.transactionIndex - right.transactionIndex;
      }
      return left.logIndex - right.logIndex;
    });

    if (eligibleCandidates[0]?.transactionHash) {
      const transactionHash = eligibleCandidates[0].transactionHash;
      const linked = await database.query<ConversionRow>(
        `
          UPDATE conversions
          SET source_tx_hash = $2,
              status = 'PENDING',
              failure_reason = NULL,
              updated_at = NOW()
          WHERE id = $1
            AND direction = 'USDC_TO_IDR'
            AND source_tx_hash IS NULL
            AND status IN ('PENDING', 'FAILED')
          RETURNING *
        `,
        [intent.id, transactionHash]
      );
      if (linked.rows[0]) {
        await reconcileSell(
          linked.rows[0],
          intent.embedded_wallet_address
        );
        return;
      }
    }

    await database.query(
      `
        UPDATE conversions
        SET sell_intent_scanned_block = $2, updated_at = NOW()
        WHERE id = $1 AND source_tx_hash IS NULL
      `,
      [intent.id, toBlock.toString()]
    );
  }

  const currentScannedBlock =
    fromBlock <= toBlock ? toBlock : scannedBlock;
  const expiration = intent.sell_intent_expires_at?.getTime();
  if (
    expiration !== undefined &&
    Date.now() > expiration + sellIntentRecoveryGraceMs &&
    currentScannedBlock >= safeHead
  ) {
    await database.query(
      `
        UPDATE conversions
        SET status = 'FAILED',
            failure_reason = 'Sell intent expired without a matching on-chain transfer',
            updated_at = NOW()
        WHERE id = $1
          AND source_tx_hash IS NULL
          AND status = 'PENDING'
      `,
      [intent.id]
    );
  } else if (
    expiration !== undefined &&
    Date.now() > expiration &&
    intent.status === 'PENDING'
  ) {
    await database.query(
      `
        UPDATE conversions
        SET status = 'FAILED',
            failure_reason = 'Sell intent expired; checking for a delayed transfer',
            updated_at = NOW()
        WHERE id = $1
          AND source_tx_hash IS NULL
          AND status = 'PENDING'
      `,
      [intent.id]
    );
  }
}

let sellIntentProcessorTimer: NodeJS.Timeout | null = null;
let sellIntentProcessing = false;

export async function processPendingSellIntents(): Promise<void> {
  if (sellIntentProcessing) {
    return;
  }
  sellIntentProcessing = true;

  try {
    const latestBlock = await opSepoliaClient.getBlockNumber();
    const safeHead = latestBlock > 2n ? latestBlock - 2n : 0n;
    const treasuryAddress = getAddress(await getTreasuryAddress());
    const rows = await database.query<UnlinkedSellIntentRow>(
      `
        SELECT c.*, a.embedded_wallet_address
        FROM conversions c
        JOIN accounts a ON a.id = c.account_id
        WHERE c.direction = 'USDC_TO_IDR'
          AND c.sell_intent_expires_at IS NOT NULL
          AND c.source_tx_hash IS NULL
          AND c.status IN ('PENDING', 'FAILED')
          AND c.sell_intent_expires_at >
            NOW() - INTERVAL '24 hours'
        ORDER BY c.created_at ASC
        LIMIT 100
      `
    );

    for (const intent of rows.rows) {
      try {
        await scanSellIntentForTransfer(
          intent,
          safeHead,
          treasuryAddress
        );
      } catch (error) {
        console.error(
          `[indoraxx-api] sell intent recovery failed (${intent.id})`,
          error
        );
      }
    }

    const linked = await database.query<
      ConversionRow & { embedded_wallet_address: string }
    >(
      `
        SELECT c.*, a.embedded_wallet_address
        FROM conversions c
        JOIN accounts a ON a.id = c.account_id
        WHERE c.direction = 'USDC_TO_IDR'
          AND c.status = 'PENDING'
          AND c.source_tx_hash IS NOT NULL
        ORDER BY c.updated_at ASC
        LIMIT 100
      `
    );
    for (const row of linked.rows) {
      try {
        await reconcileSell(row, row.embedded_wallet_address);
      } catch (error) {
        console.error(
          `[indoraxx-api] sell conversion reconciliation failed (${row.id})`,
          error
        );
      }
    }
  } finally {
    sellIntentProcessing = false;
  }
}

export function startSellIntentProcessor(): void {
  if (sellIntentProcessorTimer) {
    return;
  }
  sellIntentProcessorTimer = setInterval(() => {
    void processPendingSellIntents().catch((error: unknown) => {
      console.error(
        '[indoraxx-api] sell intent processor failed',
        error
      );
    });
  }, 10_000);
}

export function stopSellIntentProcessor(): void {
  if (sellIntentProcessorTimer) {
    clearInterval(sellIntentProcessorTimer);
    sellIntentProcessorTimer = null;
  }
}

async function findConversionById(
  conversionId: string
): Promise<ConversionRow> {
  const result = await database.query<ConversionRow>(
    'SELECT * FROM conversions WHERE id = $1',
    [conversionId]
  );
  const conversion = result.rows[0];

  if (!conversion) {
    throw new ConversionError('Conversion not found', 404);
  }

  return conversion;
}

async function loadTreasuryDelegation(): Promise<{
  walletId: string;
  address: Address;
  walletApiKey: string;
  keyShare: DelegatedKeyShare;
}> {
  const treasuryAddress = await getTreasuryAddress();
  const ownerDynamicUserId =
    process.env.OWNER_DYNAMIC_USER_ID?.trim();

  if (!ownerDynamicUserId) {
    throw new ConversionError(
      'Treasury owner is not configured',
      503
    );
  }

  const result = await database.query<{
    wallet_id: string;
    public_key: string;
    wallet_api_key_envelope: EncryptedEnvelope;
    delegated_share_envelope: EncryptedEnvelope;
  }>(
    `
      SELECT
        d.wallet_id,
        d.public_key,
        d.wallet_api_key_envelope,
        d.delegated_share_envelope
      FROM treasury_delegations d
      JOIN accounts a ON a.id = d.owner_account_id
      WHERE a.dynamic_user_id = $1
        AND d.status = 'ACTIVE'
        AND LOWER(d.public_key) = LOWER($2)
      ORDER BY d.updated_at DESC
      LIMIT 1
    `,
    [ownerDynamicUserId, treasuryAddress]
  );
  const delegation = result.rows[0];

  if (!delegation) {
    throw new ConversionError(
      'Treasury delegation is not active in this database',
      409
    );
  }

  const walletApiKey = decryptDelegatedMaterial(
    delegation.wallet_api_key_envelope
  );
  const parsedKeyShare: unknown = JSON.parse(
    decryptDelegatedMaterial(
      delegation.delegated_share_envelope
    )
  );

  if (!isDelegatedKeyShare(parsedKeyShare)) {
    throw new ConversionError(
      'Treasury delegation credentials are invalid',
      503
    );
  }

  return {
    walletId: delegation.wallet_id,
    address: getAddress(delegation.public_key),
    walletApiKey,
    keyShare: parsedKeyShare
  };
}

async function findBuyConversionByKey(
  accountId: string,
  idempotencyKey: string
): Promise<ConversionRow | null> {
  const result = await database.query<ConversionRow>(
    `
      SELECT *
      FROM conversions
      WHERE account_id = $1 AND idempotency_key = $2
    `,
    [accountId, idempotencyKey]
  );

  return result.rows[0] ?? null;
}

async function reserveBuy(
  accountId: string,
  idempotencyKey: string,
  idrAmount: bigint,
  usdcAmount: bigint,
  ownerAccountId: string,
  rateSnapshot: number,
  origin: TransactionOrigin
): Promise<{ conversion: ConversionRow; created: boolean }> {
  return inTransaction(async (client) => {
    const existing = await client.query<ConversionRow>(
      `
        SELECT *
        FROM conversions
        WHERE account_id = $1 AND idempotency_key = $2
        FOR UPDATE
      `,
      [accountId, idempotencyKey]
    );

    if (existing.rows[0]) {
      return { conversion: existing.rows[0], created: false };
    }

    if (accountId === ownerAccountId) {
      throw new ConversionError(
        'The treasury owner cannot convert against its own wallet',
        400
      );
    }

    const ownerWalletResult = await client.query(
      'SELECT id FROM idr_wallets WHERE account_id = $1',
      [ownerAccountId]
    );

    if (ownerWalletResult.rowCount !== 1) {
      throw new ConversionError(
        'Treasury IDR wallet has not been synchronized',
        409
      );
    }

    const walletResult = await client.query<WalletBalanceRow>(
      `
        SELECT account_id, id, available_balance, reserved_balance
        FROM idr_wallets
        WHERE account_id = $1
        FOR UPDATE
      `,
      [accountId]
    );
    const wallet = walletResult.rows[0];

    if (!wallet) {
      throw new ConversionError(
        'Synchronize your wallet before converting funds',
        409
      );
    }

    const principalIdr = idrAmount;
    const taxRateBps = conversionTaxConfig.buyTaxBps;
    const { taxAmountIdr } = calculateIdrTax(principalIdr, taxRateBps);
    const taxType: ConversionTaxType | null =
      taxRateBps > 0 ? 'PPN' : null;
    const totalReserveIdr = principalIdr + taxAmountIdr;

    const available = BigInt(wallet.available_balance);
    const reserved = BigInt(wallet.reserved_balance);

    if (
      totalReserveIdr > maxPostgresBigint ||
      reserved + totalReserveIdr > maxPostgresBigint
    ) {
      throw new ConversionError(
        'IDR reservation exceeds the supported balance',
        400
      );
    }

    if (available < totalReserveIdr) {
      throw new ConversionError(
        'Insufficient available IDR balance',
        409
      );
    }

    const conversionId = randomUUID();
    const insert = await client.query<ConversionRow>(
      `
        INSERT INTO conversions (
          id, account_id, direction, idr_amount,
          usdc_amount_atomic, rate_snapshot,
          tax_amount_idr, tax_rate_bps, tax_type,
          status, idempotency_key, origin
        )
        VALUES ($1, $2, 'IDR_TO_USDC', $3, $4, $5, $6, $7, $8, 'PROCESSING', $9, $10)
        RETURNING *
      `,
      [
        conversionId,
        accountId,
        principalIdr.toString(),
        usdcAmount.toString(),
        rateSnapshot,
        taxAmountIdr.toString(),
        taxRateBps,
        taxType,
        idempotencyKey,
        origin
      ]
    );

    // Flow 2: reserve principal
    const availableAfterPrincipal = available - principalIdr;
    const reservedAfterPrincipal = reserved + principalIdr;

    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = available_balance - $2,
            reserved_balance = reserved_balance + $2,
            updated_at = NOW()
        WHERE id = $1
      `,
      [wallet.id, principalIdr.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id, conversion_id, entry_type, amount,
          available_balance_after, reserved_balance_after, reference_key
        )
        VALUES ($1, $2, 'RESERVE', $3, $4, $5, $6)
      `,
      [
        wallet.id,
        conversionId,
        principalIdr.toString(),
        availableAfterPrincipal.toString(),
        reservedAfterPrincipal.toString(),
        `conversion:${conversionId}:reserve`
      ]
    );

    // Flow 1: reserve tax (only when > 0)
    if (taxAmountIdr > 0n) {
      const availableAfterTax = availableAfterPrincipal - taxAmountIdr;
      const reservedAfterTax = reservedAfterPrincipal + taxAmountIdr;

      await client.query(
        `
          UPDATE idr_wallets
          SET available_balance = available_balance - $2,
              reserved_balance = reserved_balance + $2,
              updated_at = NOW()
          WHERE id = $1
        `,
        [wallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          INSERT INTO idr_ledger_entries (
            wallet_id, conversion_id, entry_type, amount,
            available_balance_after, reserved_balance_after, reference_key
          )
          VALUES ($1, $2, 'RESERVE', $3, $4, $5, $6)
        `,
        [
          wallet.id,
          conversionId,
          taxAmountIdr.toString(),
          availableAfterTax.toString(),
          reservedAfterTax.toString(),
          `conversion:${conversionId}:tax-reserve`
        ]
      );
    }

    return { conversion: insert.rows[0], created: true };
  });
}

async function releaseBuy(
  conversionId: string,
  failureReason: string
): Promise<ConversionRow> {
  return inTransaction(async (client) => {
    const result = await client.query<ConversionRow>(
      'SELECT * FROM conversions WHERE id = $1 FOR UPDATE',
      [conversionId]
    );
    const conversion = result.rows[0];

    if (!conversion) {
      throw new ConversionError('Conversion not found', 404);
    }

    if (
      conversion.status !== 'PROCESSING' ||
      !conversion.idr_amount
    ) {
      return conversion;
    }

    const walletResult = await client.query<WalletBalanceRow>(
      `
        SELECT account_id, id, available_balance, reserved_balance
        FROM idr_wallets
        WHERE account_id = $1
        FOR UPDATE
      `,
      [conversion.account_id]
    );
    const wallet = walletResult.rows[0];

    if (!wallet) {
      throw new Error('Conversion IDR wallet was not found');
    }

    const principalIdr = BigInt(conversion.idr_amount);
    const taxAmountIdr = BigInt(conversion.tax_amount_idr ?? '0');
    const totalReleaseIdr = principalIdr + taxAmountIdr;
    const available = BigInt(wallet.available_balance);
    const reserved = BigInt(wallet.reserved_balance);

    if (
      reserved < totalReleaseIdr ||
      available + totalReleaseIdr > maxPostgresBigint
    ) {
      throw new Error('Conversion IDR reservation is inconsistent');
    }

    // Flow 2: release principal
    const availableAfterPrincipal = available + principalIdr;
    const reservedAfterPrincipal = reserved - principalIdr;

    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = available_balance + $2,
            reserved_balance = reserved_balance - $2,
            updated_at = NOW()
        WHERE id = $1
      `,
      [wallet.id, principalIdr.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id, conversion_id, entry_type, amount,
          available_balance_after, reserved_balance_after, reference_key
        )
        VALUES ($1, $2, 'RELEASE', $3, $4, $5, $6)
      `,
      [
        wallet.id,
        conversion.id,
        principalIdr.toString(),
        availableAfterPrincipal.toString(),
        reservedAfterPrincipal.toString(),
        `conversion:${conversion.id}:release`
      ]
    );

    // Flow 1: release tax (only when > 0)
    if (taxAmountIdr > 0n) {
      const availableAfterTax = availableAfterPrincipal + taxAmountIdr;
      const reservedAfterTax = reservedAfterPrincipal - taxAmountIdr;

      await client.query(
        `
          UPDATE idr_wallets
          SET available_balance = available_balance + $2,
              reserved_balance = reserved_balance - $2,
              updated_at = NOW()
          WHERE id = $1
        `,
        [wallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          INSERT INTO idr_ledger_entries (
            wallet_id, conversion_id, entry_type, amount,
            available_balance_after, reserved_balance_after, reference_key
          )
          VALUES ($1, $2, 'RELEASE', $3, $4, $5, $6)
        `,
        [
          wallet.id,
          conversion.id,
          taxAmountIdr.toString(),
          availableAfterTax.toString(),
          reservedAfterTax.toString(),
          `conversion:${conversion.id}:tax-release`
        ]
      );
    }

    const updated = await client.query<ConversionRow>(
      `
        UPDATE conversions
        SET status = 'FAILED', failure_reason = $2, updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [conversion.id, failureReason]
    );

    return updated.rows[0];
  });
}

async function completeBuy(
  conversionId: string
): Promise<ConversionRow> {
  return inTransaction(async (client) => {
    const result = await client.query<ConversionRow>(
      'SELECT * FROM conversions WHERE id = $1 FOR UPDATE',
      [conversionId]
    );
    const conversion = result.rows[0];

    if (!conversion) {
      throw new ConversionError('Conversion not found', 404);
    }

    if (conversion.status !== 'PROCESSING') {
      return conversion;
    }

    if (!conversion.idr_amount) {
      throw new Error('Conversion amount is missing');
    }

    const ownerDynamicUserId =
      process.env.OWNER_DYNAMIC_USER_ID?.trim();

    if (!ownerDynamicUserId) {
      throw new ConversionError(
        'Treasury owner is not configured',
        503
      );
    }

    const ownerResult = await client.query<{ id: string }>(
      'SELECT id FROM accounts WHERE dynamic_user_id = $1 AND role = $2',
      [ownerDynamicUserId, 'OWNER']
    );
    const ownerAccountId = ownerResult.rows[0]?.id;

    if (!ownerAccountId) {
      throw new ConversionError(
        'Treasury IDR wallet has not been synchronized',
        409
      );
    }

    const walletResult = await client.query<WalletBalanceRow>(
      `
        SELECT account_id, id, available_balance, reserved_balance
        FROM idr_wallets
        WHERE account_id = ANY($1::uuid[])
        ORDER BY account_id
        FOR UPDATE
      `,
      [[ownerAccountId, conversion.account_id]]
    );
    const wallets = new Map(
      walletResult.rows.map((wallet) => [
        wallet.account_id,
        wallet
      ])
    );
    const ownerWallet = wallets.get(ownerAccountId);
    const userWallet = wallets.get(conversion.account_id);

    if (!ownerWallet || !userWallet) {
      throw new ConversionError(
        'Owner and user IDR wallets must be synchronized',
        409
      );
    }

    const principalIdr = BigInt(conversion.idr_amount);
    const taxAmountIdr = BigInt(conversion.tax_amount_idr ?? '0');
    const totalDebitIdr = principalIdr + taxAmountIdr;
    const userReserved = BigInt(userWallet.reserved_balance);
    const ownerAvailable = BigInt(ownerWallet.available_balance);

    if (
      userReserved < totalDebitIdr ||
      ownerAvailable + totalDebitIdr > maxPostgresBigint
    ) {
      throw new Error('Conversion ledger balances are inconsistent');
    }

    // Flow 2: principal conversion
    const userReservedAfterPrincipal = userReserved - principalIdr;
    const ownerAvailableAfterPrincipal = ownerAvailable + principalIdr;

    await client.query(
      `
        UPDATE idr_wallets
        SET reserved_balance = reserved_balance - $2, updated_at = NOW()
        WHERE id = $1
      `,
      [userWallet.id, principalIdr.toString()]
    );
    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = available_balance + $2, updated_at = NOW()
        WHERE id = $1
      `,
      [ownerWallet.id, principalIdr.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id, conversion_id, entry_type, amount,
          available_balance_after, reserved_balance_after, reference_key
        )
        VALUES
          ($1, $2, 'DEBIT', $3, $4, $5, $6),
          ($7, $2, 'CREDIT', $3, $8, $9, $10)
      `,
      [
        userWallet.id,
        conversion.id,
        principalIdr.toString(),
        userWallet.available_balance,
        userReservedAfterPrincipal.toString(),
        `conversion:${conversion.id}:user-debit`,
        ownerWallet.id,
        ownerAvailableAfterPrincipal.toString(),
        ownerWallet.reserved_balance,
        `conversion:${conversion.id}:owner-credit`
      ]
    );

    // Flow 1: tax (user DEBIT -> OWNER CREDIT), separated from principal flow
    if (taxAmountIdr > 0n) {
      // shortcut: tax held in OWNER wallet, move to a TAX_PAYABLE wallet before real remittance
      const userReservedAfterTax = userReservedAfterPrincipal - taxAmountIdr;
      const ownerAvailableAfterTax =
        ownerAvailableAfterPrincipal + taxAmountIdr;

      await client.query(
        `
          UPDATE idr_wallets
          SET reserved_balance = reserved_balance - $2, updated_at = NOW()
          WHERE id = $1
        `,
        [userWallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          UPDATE idr_wallets
          SET available_balance = available_balance + $2, updated_at = NOW()
          WHERE id = $1
        `,
        [ownerWallet.id, taxAmountIdr.toString()]
      );
      await client.query(
        `
          INSERT INTO idr_ledger_entries (
            wallet_id, conversion_id, entry_type, amount,
            available_balance_after, reserved_balance_after, reference_key
          )
          VALUES
            ($1, $2, 'DEBIT', $3, $4, $5, $6),
            ($7, $2, 'CREDIT', $3, $8, $9, $10)
        `,
        [
          userWallet.id,
          conversion.id,
          taxAmountIdr.toString(),
          userWallet.available_balance,
          userReservedAfterTax.toString(),
          `conversion:${conversion.id}:tax-user-debit`,
          ownerWallet.id,
          ownerAvailableAfterTax.toString(),
          ownerWallet.reserved_balance,
          `conversion:${conversion.id}:tax-owner-credit`
        ]
      );
    }

    const updated = await client.query<ConversionRow>(
      `
        UPDATE conversions
        SET status = 'COMPLETED', failure_reason = NULL,
            completed_at = NOW(), updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [conversion.id]
    );

    return updated.rows[0];
  });
}

async function reconcileBuy(
  conversion: ConversionRow,
  accountWalletAddress: string
): Promise<ConversionRow> {
  if (
    conversion.status !== 'PROCESSING' ||
    !conversion.payout_tx_hash
  ) {
    return conversion;
  }

  const receipt = await getReceipt(
    conversion.payout_tx_hash as Hex
  );

  if (!receipt) {
    return conversion;
  }

  if (receipt.status !== 'success') {
    return releaseBuy(
      conversion.id,
      'Treasury USDC payout transaction reverted; reserved IDR was released'
    );
  }

  const transfers = findMatchingTransfers(
    receipt,
    await getTreasuryAddress(),
    accountWalletAddress
  );
  const expectedAmount = BigInt(
    conversion.usdc_amount_atomic ?? '0'
  );

  if (
    transfers.length !== 1 ||
    transfers[0] !== expectedAmount
  ) {
    return releaseBuy(
      conversion.id,
      'Treasury transaction did not deliver the expected USDC amount; reserved IDR was released'
    );
  }

  return completeBuy(conversion.id);
}

export async function beginSell(
  dynamicUserId: string,
  transactionHash: unknown,
  rawRateSnapshot: unknown,
  rawSnapshotAt: unknown,
  origin: TransactionOrigin = 'INDORAX'
): Promise<ConversionResponse> {
  const hash = requireTransactionHash(transactionHash);

  let publishedSnapshot;

  try {
    publishedSnapshot =
      await requirePublishedUsdcSnapshot(
        rawRateSnapshot,
        rawSnapshotAt
      );
  } catch (error) {
    throw new ConversionError(
      error instanceof Error
        ? error.message
        : 'Invalid USDC rate snapshot',
      409
    );
  }
  const account = await findAccount(dynamicUserId);
  const accountId = account.id;

  const insert = await database.query<ConversionRow>(
    `
      INSERT INTO conversions (
        account_id, direction, idr_amount, usdc_amount_atomic,
        rate_snapshot, status, source_tx_hash, idempotency_key, origin
      )
      VALUES (
        $1, 'USDC_TO_IDR', NULL, NULL, $2, 'PENDING', $3, $4, $5
      )
      ON CONFLICT DO NOTHING
      RETURNING *
    `,
    [
      accountId,
      publishedSnapshot.rate,
      hash,
      `sell:${hash}`,
      origin
    ]
  );

  let conversion = insert.rows[0];

  if (!conversion) {
    const existing = await database.query<ConversionRow>(
      `
        SELECT *
        FROM conversions
        WHERE LOWER(source_tx_hash) = LOWER($1)
           OR (account_id = $2 AND idempotency_key = $3)
        LIMIT 1
      `,
      [hash, accountId, `sell:${hash}`]
    );
    conversion = existing.rows[0];

    if (!conversion || conversion.account_id !== accountId) {
      throw new ConversionError(
        'This transaction hash is already associated with another account',
        409
      );
    }
  }

  if (conversion.origin !== origin) {
    throw new ConversionError(
      'This transaction is associated with a different origin',
      409
    );
  }

  const reconciled = await reconcileSell(
    conversion,
    account.embedded_wallet_address
  );

  return toResponse(reconciled);
}

function parseSellIntentAmount(value: unknown): bigint {
  if (
    typeof value !== 'string' ||
    !/^[1-9]\d*$/.test(value) ||
    value.length > 78
  ) {
    throw new ConversionError(
      'A valid positive USDC atomic amount is required',
      400
    );
  }
  return BigInt(value);
}

function isPostgresUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505'
  );
}

export async function createSellIntent(
  dynamicUserId: string,
  rawExpectedAmount: unknown,
  rawRateSnapshot: unknown,
  rawSnapshotAt: unknown,
  idempotencyKeyValue: string | undefined,
  origin: TransactionOrigin = 'INDORAX'
): Promise<ConversionResponse> {
  const expectedAmount = parseSellIntentAmount(rawExpectedAmount);
  if (
    !idempotencyKeyValue ||
    idempotencyKeyValue.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(idempotencyKeyValue)
  ) {
    throw new ConversionError(
      'A valid Idempotency-Key header is required',
      400
    );
  }

  let publishedSnapshot;
  try {
    publishedSnapshot = await requirePublishedUsdcSnapshot(
      rawRateSnapshot,
      rawSnapshotAt
    );
  } catch (error) {
    throw new ConversionError(
      error instanceof Error ? error.message : 'Invalid USDC rate snapshot',
      409
    );
  }

  const account = await findAccount(dynamicUserId);
  const createdBlock = await opSepoliaClient.getBlockNumber();
  const intentKey = `sell-intent:${origin}:${idempotencyKeyValue}`;
  const expiresAt = new Date(Date.now() + sellIntentLifetimeMs);
  const initialScannedBlock =
    createdBlock > 0n ? createdBlock - 1n : 0n;

  try {
    const conversion = await inTransaction(async (client) => {
      await client.query(
        'SELECT id FROM accounts WHERE id = $1 FOR UPDATE',
        [account.id]
      );

      const existing = await client.query<ConversionRow>(
        `
          SELECT *
          FROM conversions
          WHERE account_id = $1 AND idempotency_key = $2
          FOR UPDATE
        `,
        [account.id, intentKey]
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (
          row.origin !== origin ||
          row.expected_usdc_amount_atomic !== expectedAmount.toString() ||
          row.rate_snapshot !== publishedSnapshot.rate.toString()
        ) {
          throw new ConversionError(
            'The sell intent key was already used with different terms',
            409
          );
        }
        return row;
      }

      const activeIntent = await client.query<{ id: string }>(
        `
          SELECT id
          FROM conversions
          WHERE account_id = $1
            AND origin = $2
            AND direction = 'USDC_TO_IDR'
            AND status IN ('PENDING', 'PROCESSING')
          LIMIT 1
          FOR UPDATE
        `,
        [account.id, origin]
      );
      if (activeIntent.rows[0]) {
        throw new ConversionError(
          'A sell transaction is already pending for this wallet',
          409
        );
      }

      const inserted = await client.query<ConversionRow>(
        `
          INSERT INTO conversions (
            account_id, direction, rate_snapshot, status,
            idempotency_key, origin, expected_usdc_amount_atomic,
            sell_intent_expires_at, sell_intent_snapshot_at,
            sell_intent_created_block,
            sell_intent_scanned_block
          )
          VALUES (
            $1, 'USDC_TO_IDR', $2, 'PENDING',
            $3, $4, $5, $6, $7, $8, $9
          )
          RETURNING *
        `,
        [
          account.id,
          publishedSnapshot.rate,
          intentKey,
          origin,
          expectedAmount.toString(),
          expiresAt,
          publishedSnapshot.snapshotAt,
          createdBlock.toString(),
          initialScannedBlock.toString()
        ]
      );
      return inserted.rows[0];
    });

    return toResponse(conversion);
  } catch (error) {
    if (error instanceof ConversionError) {
      throw error;
    }
    if (isPostgresUniqueViolation(error)) {
      throw new ConversionError(
        'A sell transaction is already pending for this wallet',
        409
      );
    }
    throw error;
  }
}

export async function submitSellIntentTransaction(
  dynamicUserId: string,
  conversionId: string,
  transactionHash: unknown,
  origin: TransactionOrigin = 'INDORAX'
): Promise<ConversionResponse> {
  const hash = requireTransactionHash(transactionHash);
  const { conversion, walletAddress } = await findConversion(
    dynamicUserId,
    conversionId
  );
  if (
    conversion.direction !== 'USDC_TO_IDR' ||
    conversion.origin !== origin ||
    conversion.sell_intent_expires_at === null ||
    conversion.sell_intent_expires_at === undefined
  ) {
    throw new ConversionError('Sell intent not found', 404);
  }

  if (conversion.source_tx_hash) {
    if (conversion.source_tx_hash.toLowerCase() !== hash) {
      throw new ConversionError(
        'A different transaction hash is already attached to this sell intent',
        409
      );
    }
    return toResponse(await reconcileSell(conversion, walletAddress));
  }

  if (conversion.status !== 'PENDING') {
    throw new ConversionError('Sell intent is no longer active', 409);
  }

  let updated: ConversionRow | undefined;
  try {
    const result = await database.query<ConversionRow>(
      `
        UPDATE conversions
        SET source_tx_hash = $2, updated_at = NOW()
        WHERE id = $1
          AND account_id = $3
          AND origin = $4
          AND status = 'PENDING'
          AND source_tx_hash IS NULL
        RETURNING *
      `,
      [conversion.id, hash, conversion.account_id, origin]
    );
    updated = result.rows[0];
  } catch (error) {
    if (isPostgresUniqueViolation(error)) {
      throw new ConversionError(
        'This transaction hash is already associated with another conversion',
        409
      );
    }
    throw error;
  }

  if (!updated) {
    throw new ConversionError('Sell intent is no longer active', 409);
  }

  return toResponse(await reconcileSell(updated, walletAddress));
}

export async function listPendingConversions(
  dynamicUserId: string,
  origin: TransactionOrigin
): Promise<ConversionResponse[]> {
  const result = await database.query<
    ConversionRow & { embedded_wallet_address: string }
  >(
    `
      SELECT c.*, a.embedded_wallet_address
      FROM conversions c
      JOIN accounts a ON a.id = c.account_id
      WHERE a.dynamic_user_id = $1
        AND c.origin = $2
        AND c.status IN ('PENDING', 'PROCESSING')
      ORDER BY c.created_at DESC
      LIMIT 10
    `,
    [dynamicUserId, origin]
  );

  return Promise.all(
    result.rows.map(async (row) => {
      const { embedded_wallet_address: walletAddress, ...conversion } = row;
      const reconciled =
        conversion.direction === 'USDC_TO_IDR' &&
        conversion.source_tx_hash
          ? await reconcileSell(conversion, walletAddress)
          : conversion;
      return toResponse(reconciled);
    })
  );
}

export async function beginBuy(
  dynamicUserId: string,
  rawIdrAmount: unknown,
  idempotencyKeyValue: string | undefined,
  rawRateSnapshot: unknown,
  rawSnapshotAt: unknown,
  origin: TransactionOrigin = 'INDORAX'
): Promise<ConversionResponse> {
  let publishedSnapshot;

  try {
    publishedSnapshot =
      await requirePublishedUsdcSnapshot(
        rawRateSnapshot,
        rawSnapshotAt
      );
  } catch (error) {
    throw new ConversionError(
      error instanceof Error
        ? error.message
        : 'Invalid USDC rate snapshot',
      409
    );
  }

  const idrAmount =
    parseIdrAmount(rawIdrAmount);

  const usdcAmount = idrToUsdcAtomic(
    idrAmount,
    BigInt(publishedSnapshot.rate)
  );

  if (usdcAmount <= 0n) {
    throw new ConversionError(
      'IDR amount is too small to receive USDC',
      400
    );
  }

  if (
    !idempotencyKeyValue ||
    idempotencyKeyValue.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(idempotencyKeyValue)
  ) {
    throw new ConversionError(
      'A valid Idempotency-Key header is required',
      400
    );
  }

  const account = await findAccount(dynamicUserId);
  const accountId = account.id;

  const existing = await findBuyConversionByKey(
    accountId,
    idempotencyKeyValue
  );

  if (existing) {
    if (
      existing.idr_amount !==
        idrAmount.toString() ||
      existing.rate_snapshot !==
        publishedSnapshot.rate.toString()
    ) {
      throw new ConversionError(
        'Idempotency key was already used for a different amount or rate',
        409
      );
    }
    if (existing.origin !== origin) {
      throw new ConversionError(
        'Idempotency key is associated with a different origin',
        409
      );
    }

    return toResponse(
      await reconcileBuy(existing, account.embedded_wallet_address)
    );
  }

  const dynamicEnvironmentId =
    process.env.DYNAMIC_ENVIRONMENT_ID?.trim();
  const dynamicServerApiKey =
    process.env.DYNAMIC_SERVER_API_KEY?.trim();

  if (!dynamicEnvironmentId || !dynamicServerApiKey) {
    throw new ConversionError(
      'Dynamic delegated signing is not configured',
      503
    );
  }

  if (process.platform === 'win32') {
    throw new ConversionError(
      'Dynamic delegated signing requires a Linux or macOS API runtime',
      503
    );
  }

  const delegation = await loadTreasuryDelegation();
  const ownerDynamicUserId =
    process.env.OWNER_DYNAMIC_USER_ID?.trim();

  if (!ownerDynamicUserId) {
    throw new ConversionError(
      'Treasury owner is not configured',
      503
    );
  }

  const ownerAccountResult = await database.query<{ id: string }>(
    `
      SELECT id
      FROM accounts
      WHERE dynamic_user_id = $1 AND role = 'OWNER'
    `,
    [ownerDynamicUserId]
  );
  const ownerAccountId = ownerAccountResult.rows[0]?.id;

  if (!ownerAccountId) {
    throw new ConversionError(
      'Treasury owner account has not been synchronized',
      409
    );
  }

  if (ownerAccountId === accountId) {
    throw new ConversionError(
      'The treasury owner cannot convert against its own wallet',
      400
    );
  }

  const reserved = await reserveBuy(
    accountId,
    idempotencyKeyValue,
    idrAmount,
    usdcAmount,
    ownerAccountId,
    publishedSnapshot.rate,
    origin
  );

  if (!reserved.created) {
    if (reserved.conversion.idr_amount !== idrAmount.toString()) {
      throw new ConversionError(
        'Idempotency key was already used for a different amount',
        409
      );
    }
    if (reserved.conversion.origin !== origin) {
      throw new ConversionError(
        'Idempotency key is associated with a different origin',
        409
      );
    }

    return toResponse(
      await reconcileBuy(
        reserved.conversion,
        account.embedded_wallet_address
      )
    );
  }

  let transactionHash: Hex | null = null;
  let signedTransaction: Hex | null = null;

  try {
    const tokenBalance = await opSepoliaClient.readContract({
      address: usdcAddress,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [delegation.address]
    });

    if (tokenBalance < usdcAmount) {
      throw new ConversionError(
        'Treasury has insufficient USDC liquidity',
        409
      );
    }

    const transactionData = encodeFunctionData({
      abi: erc20Abi,
      functionName: 'transfer',
      args: [getAddress(account.embedded_wallet_address), usdcAmount]
    });
    const nonce = await opSepoliaClient.getTransactionCount({
      address: delegation.address,
      blockTag: 'pending'
    });
    const gasLimit = await opSepoliaClient.estimateGas({
      account: delegation.address,
      to: usdcAddress,
      data: transactionData
    });
    const feeData = await opSepoliaClient.estimateFeesPerGas();
    let transaction: TransactionSerializable;

    if (
      feeData.maxFeePerGas !== undefined &&
      feeData.maxPriorityFeePerGas !== undefined
    ) {
      transaction = {
        type: 'eip1559',
        to: usdcAddress,
        data: transactionData,
        value: 0n,
        chainId: INDORAXX_CONFIG.network.chainId,
        nonce,
        gas: gasLimit,
        maxFeePerGas: feeData.maxFeePerGas,
        maxPriorityFeePerGas: feeData.maxPriorityFeePerGas
      };
    } else {
      transaction = {
        type: 'legacy',
        to: usdcAddress,
        data: transactionData,
        value: 0n,
        chainId: INDORAXX_CONFIG.network.chainId,
        nonce,
        gas: gasLimit,
        gasPrice: await opSepoliaClient.getGasPrice()
      };
    }

    const dynamicSdk = await loadDynamicDelegatedSdk();
    const signed = await dynamicSdk.delegatedSignTransaction(
      dynamicSdk.createDelegatedEvmWalletClient({
        environmentId: dynamicEnvironmentId,
        apiKey: dynamicServerApiKey
      }),
      {
        walletId: delegation.walletId,
        walletApiKey: delegation.walletApiKey,
        keyShare: delegation.keyShare,
        transaction
      }
    );

    if (!isHex(signed)) {
      throw new Error('Dynamic returned an invalid signed transaction');
    }

    signedTransaction = signed;
    transactionHash = keccak256(signedTransaction);

    const storedHash = await database.query(
      `
        UPDATE conversions
        SET payout_tx_hash = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'PROCESSING'
          AND payout_tx_hash IS NULL
        RETURNING id
      `,
      [reserved.conversion.id, transactionHash]
    );

    if (storedHash.rowCount !== 1) {
      throw new Error('Conversion payout hash could not be stored');
    }
  } catch (error) {
    if (!transactionHash) {
      console.error(
        '[indoraxx-api] treasury payout signing failed',
        error
      );

      return toResponse(
        await releaseBuy(
          reserved.conversion.id,
          'Treasury payout could not be signed; reserved IDR was released'
        )
      );
    }

    console.error(
      '[indoraxx-api] treasury payout hash could not be persisted',
      error
    );
    return toResponse(
      await findConversionById(reserved.conversion.id)
    );
  }

  if (!signedTransaction || !transactionHash) {
    return toResponse(
      await findConversionById(reserved.conversion.id)
    );
  }

  try {
    const broadcastHash = await opSepoliaClient.sendRawTransaction({
      serializedTransaction: signedTransaction
    });

    if (broadcastHash.toLowerCase() !== transactionHash.toLowerCase()) {
      console.error(
        '[indoraxx-api] broadcast transaction hash did not match the signed hash'
      );
    }
  } catch (error) {
    console.error(
      '[indoraxx-api] treasury payout broadcast outcome is uncertain',
      error
    );
  }

  const updated = await findConversionById(
    reserved.conversion.id
  );

  return toResponse(
    await reconcileBuy(updated, account.embedded_wallet_address)
  );
}

export async function getConversionStatus(
  dynamicUserId: string,
  conversionId: string,
  origin: TransactionOrigin = 'INDORAX'
): Promise<ConversionResponse> {
  const { conversion, walletAddress } = await findConversion(
    dynamicUserId,
    conversionId
  );
  if (conversion.origin !== origin) {
    throw new ConversionError('Conversion not found', 404);
  }

  const reconciled =
    conversion.direction === 'USDC_TO_IDR'
      ? await reconcileSell(conversion, walletAddress)
      : await reconcileBuy(conversion, walletAddress);

  return toResponse(reconciled);
}

export async function listConversions(
  dynamicUserId: string,
  rawLimit?: string
): Promise<ConversionResponse[]> {
  let limit: number;
  try {
    limit = parseHistoryLimit(rawLimit);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Limit must be an integer between 1 and 100';
    throw new ConversionError(message, 400);
  }

  const result = await database.query<ConversionRow>(
    `
      SELECT c.*
      FROM conversions c
      JOIN accounts a ON a.id = c.account_id
      WHERE a.dynamic_user_id = $1
      ORDER BY c.created_at DESC
      LIMIT $2
    `,
    [dynamicUserId, limit]
  );

  return result.rows.map(toResponse);
}
