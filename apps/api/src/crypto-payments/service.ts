import { randomUUID } from 'node:crypto';
import {
  decodeEventLog,
  parseAbiItem,
  type Address,
  type Hex
} from 'viem';
import type { PoolClient } from 'pg';
import { INDORAXX_CONFIG } from '@indoraxx/shared';
import { database, inTransaction } from '../database/client.js';
import { getDooitPublicClient } from '../blockchain/dooitClient.js';
import { getMarketRates } from '../rates/tokocrypto.js';
import {
  createWithdrawal,
  getWithdrawal,
  processWithdrawalById
} from '../withdrawals/service.js';
import { normalizeWithdrawalEmail } from '../withdrawals/validation.js';
import {
  callDooitWithScope,
  daspAuthorizationAcknowledgements,
  daspLockAcknowledgements,
  daspRefundAcknowledgements,
  daspRefundClaimableAcknowledgements,
  daspResolutionAcknowledgements,
  daspResolutionClaimableAcknowledgements,
  requireDaspLifecycleAcknowledgements
} from './dasp-operations.js';
import {
  createCryptoDaspTerms,
  completeCryptoAssetTerms,
  createDaspKit,
  cryptoDaspConfiguration,
  cryptoDaspPublicNetwork
} from './dasp.js';
import {
  createXopayCryptoCheckout,
  getXopayCryptoCheckout,
  requestXopayCryptoPayout,
  resolveXopayCryptoQr,
  XopayCryptoPayError,
  type XopayCryptoQrResolution,
  type XopayCryptoCheckout
} from './xopay-client.js';
import {
  canPayoutCryptoPayment,
  type CryptoPaymentStatus
} from './workflow.js';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const lockEvent = parseAbiItem(
  'event PaymentLocked(bytes32 indexed paymentId, bytes32 indexed termsHash, address indexed fundingWallet, uint256 assetAmount, uint256 fiatAmount, address assetReleaseRecipient, address refundRecipient, address pspSigner, address daspResolutionSigner, bytes32 authorizationPolicyVersion, uint64 longStopAt, uint64 emergencyExitAt)'
);
const resolvedEvent = parseAbiItem(
  'event PaymentResolved(bytes32 indexed paymentId, bytes32 indexed termsHash, bytes32 indexed basisDigest, uint8 basis, uint8 outcome, uint256 amount, address recipient, bool deliveredDirectly)'
);
const claimedEvent = parseAbiItem(
  'event Claimed(address indexed account, address indexed recipient, uint256 amount)'
);

interface CryptoPaymentRow {
  id: string;
  account_id: string;
  dynamic_user_id: string;
  customer_email: string;
  idempotency_key: string;
  merchant_qr: string;
  fiat_amount: string;
  asset_amount: string;
  rate_numerator: string;
  rate_denominator: string;
  rate_expires_at: string;
  funding_wallet: string;
  checkout_id: string | null;
  checkout_url: string | null;
  dooit_payment_id: string | null;
  dasp_terms: Record<string, unknown> | null;
  funding_authorization: Record<string, unknown> | null;
  lock_transaction_hash: string | null;
  resolution_transaction_hash: string | null;
  refund_transaction_hash: string | null;
  refund_claim_transaction_hash: string | null;
  withdrawal_id: string | null;
  merchant_transaction_id: string | null;
  status: CryptoPaymentStatus;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

export class CryptoPaymentError extends Error {
  constructor(
    public readonly statusCode: 400 | 403 | 404 | 409 | 503,
    message: string
  ) {
    super(message);
  }
}

export interface CreateCryptoPaymentInput {
  qr: string;
  idempotencyKey: string;
}

function mapCryptoPayment(
  row: CryptoPaymentRow,
  checkout?: XopayCryptoCheckout | null
) {
  return {
    id: row.id,
    amount: Number(BigInt(row.fiat_amount)),
    currency: 'IDR',
    assetAmountAtomic: row.asset_amount,
    rateIdrPerUsdc:
      Number(BigInt(row.rate_numerator)) / Number(BigInt(row.rate_denominator)),
    merchant: checkout?.merchant ?? null,
    status: row.status,
    checkoutUrl: row.checkout_url,
    paymentId: row.dooit_payment_id,
    lockTransactionHash: row.lock_transaction_hash,
    withdrawalId: row.withdrawal_id,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    hostedCheckoutStatus: checkout?.status ?? null,
    fundingAuthorization: row.funding_authorization,
    resolution: checkout?.resolution ?? null,
    resolutionTransactionHash: row.resolution_transaction_hash,
    refundTransactionHash: row.refund_transaction_hash,
    refundClaimTransactionHash: row.refund_claim_transaction_hash,
    network: cryptoDaspPublicNetwork()
  };
}

async function lockCryptoPayment(
  client: PoolClient,
  dynamicUserId: string,
  paymentId: string
): Promise<CryptoPaymentRow | null> {
  const result = await client.query<CryptoPaymentRow>(
    `
      SELECT payment.*
      FROM crypto_payments payment
      WHERE payment.dynamic_user_id = $1 AND payment.id = $2
      FOR UPDATE
    `,
    [dynamicUserId, paymentId]
  );
  return result.rows[0] ?? null;
}

function safeCheckoutUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CryptoPaymentError(503, 'XoPay returned an invalid hosted checkout URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new CryptoPaymentError(503, 'XoPay hosted checkout must use HTTPS');
  }
  return url.toString();
}

function getAssetAmount(fiatAmount: number, rateIdrPerUsdc: number): string {
  if (!Number.isSafeInteger(rateIdrPerUsdc) || rateIdrPerUsdc <= 0) {
    throw new CryptoPaymentError(503, 'USDC/IDR quote is unavailable');
  }
  const rate = BigInt(rateIdrPerUsdc);
  const fiat = BigInt(fiatAmount);
  const atomic = (fiat * 1_000_000n + rate - 1n) / rate;
  if (atomic <= 0n) {
    throw new CryptoPaymentError(400, 'Payment amount is below the supported USDC precision');
  }
  return atomic.toString();
}

async function resolveFixedXopayQr(qr: string): Promise<XopayCryptoQrResolution> {
  if (!qr.trim() || qr.length > 4096) {
    throw new CryptoPaymentError(400, 'A valid XoPay QR is required');
  }
  try {
    return await resolveXopayCryptoQr(qr);
  } catch (error) {
    if (error instanceof XopayCryptoPayError) {
      const statusCode = error.statusCode === 410 ? 409 : error.statusCode;
      if (statusCode === 400 || statusCode === 404 || statusCode === 409) {
        throw new CryptoPaymentError(statusCode, error.message);
      }
    }
    throw error;
  }
}

export async function resolveCryptoPaymentQr(
  emailValue: string | null,
  qr: string
): Promise<{
  amount: number;
  currency: 'IDR';
  assetAmountAtomic: string;
  rateIdrPerUsdc: number;
  merchant: XopayCryptoQrResolution['merchant'];
}> {
  if (!normalizeWithdrawalEmail(emailValue ?? '')) {
    throw new CryptoPaymentError(409, 'A verified account email is required for Crypto Pay');
  }
  const resolution = await resolveFixedXopayQr(qr);
  const rateIdrPerUsdc = getMarketRates().usdc.rate;
  return {
    amount: resolution.amount,
    currency: 'IDR',
    assetAmountAtomic: getAssetAmount(resolution.amount, rateIdrPerUsdc),
    rateIdrPerUsdc,
    merchant: resolution.merchant
  };
}

export async function createCryptoPayment(
  dynamicUserId: string,
  emailValue: string | null,
  input: CreateCryptoPaymentInput
): Promise<ReturnType<typeof mapCryptoPayment>> {
  const email = normalizeWithdrawalEmail(emailValue ?? '');
  if (!email) {
    throw new CryptoPaymentError(409, 'A verified account email is required for Crypto Pay');
  }
  const assetReference = INDORAXX_CONFIG.token.symbol;
  const { amount } = await resolveFixedXopayQr(input.qr);

  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new CryptoPaymentError(400, 'XoPay returned an invalid QR amount');
  }
  const paymentSigner = cryptoDaspConfiguration().paymentSignerAddress;

  const accountResult = await database.query<{
    id: string;
    role: 'OWNER' | 'USER';
    embedded_wallet_address: string;
  }>(
    `
      SELECT id, role, embedded_wallet_address
      FROM accounts
      WHERE dynamic_user_id = $1
      LIMIT 1
    `,
    [dynamicUserId]
  );
  const account = accountResult.rows[0];
  if (!account) {
    throw new CryptoPaymentError(409, 'Synchronize your Indorax account before Crypto Pay');
  }
  if (account.role === 'OWNER') {
    throw new CryptoPaymentError(403, 'The Indorax owner cannot create customer Crypto Pay payments');
  }
  if (account.embedded_wallet_address.toLowerCase() === paymentSigner.toLowerCase()) {
    throw new CryptoPaymentError(
      503,
      'DOOIT DASP payment signer must differ from the funding wallet'
    );
  }

  const rateSnapshot = getMarketRates().usdc;
  const assetAmount = getAssetAmount(amount, rateSnapshot.rate);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const rate = {
    numerator: String(rateSnapshot.rate),
    denominator: '1',
    expiresAt: String(nowSeconds + 7_200)
  };
  const id = randomUUID();

  const row = await inTransaction(async (client) => {
    const existing = await client.query<CryptoPaymentRow>(
      `
        SELECT * FROM crypto_payments
        WHERE account_id = $1 AND idempotency_key = $2
        FOR UPDATE
      `,
      [account.id, input.idempotencyKey]
    );
    if (existing.rows[0]) {
      const replay = existing.rows[0];
      if (
        replay.merchant_qr !== input.qr ||
        BigInt(replay.fiat_amount) !== BigInt(amount)
      ) {
        throw new CryptoPaymentError(409, 'Idempotency-Key was already used with different Crypto Pay details');
      }
      return replay;
    }

    const inserted = await client.query<CryptoPaymentRow>(
      `
        INSERT INTO crypto_payments (
          id, account_id, dynamic_user_id, customer_email, idempotency_key,
          merchant_qr, fiat_amount, asset_amount, rate_numerator,
          rate_denominator, rate_expires_at, funding_wallet
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *
      `,
      [
        id,
        account.id,
        dynamicUserId,
        email,
        input.idempotencyKey,
        input.qr,
        amount,
        assetAmount,
        rate.numerator,
        rate.denominator,
        rate.expiresAt,
        account.embedded_wallet_address
      ]
    );
    return inserted.rows[0]!;
  });

  if (!row.checkout_id) {
    const result = await createXopayCryptoCheckout({
      indoraxPaymentId: row.id,
      qr: row.merchant_qr,
      amount: Number(BigInt(row.fiat_amount)),
      email: row.customer_email,
      fundingWallet: row.funding_wallet,
      assetReference,
      assetAmount: row.asset_amount,
      rate: {
        numerator: row.rate_numerator,
        denominator: row.rate_denominator,
        expiresAt: row.rate_expires_at
      }
    });
    const checkoutUrl = safeCheckoutUrl(result.checkoutUrl);
    const updated = await database.query<CryptoPaymentRow>(
      `
        UPDATE crypto_payments
        SET checkout_id = $2, checkout_url = $3, dooit_payment_id = $4, updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [row.id, result.checkout.id, checkoutUrl, result.checkout.paymentId]
    );
    return mapCryptoPayment(updated.rows[0]!, result.checkout);
  }

  const existingCheckout = await getXopayCryptoCheckout(row.checkout_id);
  return mapCryptoPayment(row, existingCheckout);
}

async function ensureDaspAssetTerms(
  row: CryptoPaymentRow,
  checkout: XopayCryptoCheckout
): Promise<CryptoPaymentRow> {
  if (!checkout.paymentId) {
    return row;
  }
  const paymentId = checkout.paymentId;
  const kit = createDaspKit();
  const payment = await callDooitWithScope(
    'payments:read',
    () => kit.getPayment(paymentId)
  );
  let terms = row.dasp_terms as unknown as ReturnType<typeof createCryptoDaspTerms> | null;
  if (!terms) {
    if (!payment.registrationExpiresAt) {
      throw new Error('DOOIT payment registration expiry is unavailable');
    }
    terms = createCryptoDaspTerms({
      quote: checkout.assetQuote,
      email: row.customer_email,
      registrationExpiresAt: payment.registrationExpiresAt,
      instructionExpiresAt: checkout.instructionExpiresAt
    });
    const savedTerms = await database.query<CryptoPaymentRow>(
      `
        UPDATE crypto_payments
        SET dasp_terms = $2, dooit_payment_id = $3, updated_at = NOW()
        WHERE id = $1 AND dasp_terms IS NULL
        RETURNING *
      `,
      [row.id, JSON.stringify(terms), paymentId]
    );
    if (savedTerms.rows[0]) {
      row = savedTerms.rows[0];
      terms = row.dasp_terms as unknown as ReturnType<typeof createCryptoDaspTerms>;
    } else {
      const latest = await database.query<CryptoPaymentRow>(
        'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
        [row.id]
      );
      if (!latest.rows[0]?.funding_authorization) {
        throw new Error('DOOIT funding authorization could not be persisted');
      }
      row = latest.rows[0];
    }
  }

  let acknowledgementsVerified = false;
  if (!row.funding_authorization) {
    const completed = await completeCryptoAssetTerms({
      paymentId,
      idempotencyKey: `indorax-cryptopay:${row.id}:asset-terms`,
      terms,
      payment
    });
    acknowledgementsVerified = true;
    const saved = await database.query<CryptoPaymentRow>(
      `
        UPDATE crypto_payments
        SET funding_authorization = $2, status = 'LOCK_PENDING', updated_at = NOW()
        WHERE id = $1 AND status IN ('CHECKOUT_PENDING', 'AWAITING_LOCK')
        RETURNING *
      `,
      [row.id, JSON.stringify(completed.fundingAuthorization)]
    );
    if (saved.rows[0]) {
      row = saved.rows[0];
    } else {
      const latest = await database.query<CryptoPaymentRow>(
        'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
        [row.id]
      );
      row = latest.rows[0] ?? row;
    }
  }
  if (!acknowledgementsVerified && row.funding_authorization) {
    await requireDaspLifecycleAcknowledgements(
      kit,
      paymentId,
      daspAuthorizationAcknowledgements
    );
  }
  return row;
}

async function refreshCryptoPayment(
  dynamicUserId: string,
  paymentId: string
): Promise<{ payment: ReturnType<typeof mapCryptoPayment>; checkout: XopayCryptoCheckout | null }> {
  if (!uuidPattern.test(paymentId)) {
    throw new CryptoPaymentError(400, 'Invalid Crypto Pay ID');
  }
  const result = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  let row = result.rows[0];
  if (!row) {
    throw new CryptoPaymentError(404, 'Crypto Pay payment not found');
  }

  let checkout: XopayCryptoCheckout | null = null;
  if (row.checkout_id) {
    checkout = await getXopayCryptoCheckout(row.checkout_id);
    if (
      checkout.status === 'FAILED' &&
      ['CHECKOUT_PENDING', 'AWAITING_LOCK', 'LOCK_PENDING'].includes(row.status)
    ) {
      await database.query(
        `
          UPDATE crypto_payments SET status = 'FAILED',
            failure_reason = 'XOPAY_CHECKOUT_FAILED', updated_at = NOW()
          WHERE id = $1 AND status NOT IN ('COMPLETED', 'FAILED')
        `,
        [row.id]
      );
    } else if (
      checkout.status === 'RESOLUTION_PENDING' &&
      row.status === 'PAYOUT_PENDING'
    ) {
      await database.query(
        `
          UPDATE crypto_payments
          SET status = 'RESOLUTION_PENDING', updated_at = NOW()
          WHERE id = $1 AND status = 'PAYOUT_PENDING'
        `,
        [row.id]
      );
    } else if (
      checkout.status === 'COMPLETED' &&
      row.status === 'RESOLUTION_PENDING'
    ) {
      await database.query(
        `
          UPDATE crypto_payments
          SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND status = 'RESOLUTION_PENDING'
        `,
        [row.id]
      );
    } else if (checkout.status === 'AUTHORIZED' && checkout.paymentId && row.status === 'CHECKOUT_PENDING') {
      row = await ensureDaspAssetTerms(row, checkout);
      await database.query(
        'UPDATE crypto_payments SET dooit_payment_id = $2 WHERE id = $1',
        [row.id, checkout.paymentId]
      );
    }
  }

  const current = await database.query<CryptoPaymentRow>(
    'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
    [row.id]
  );
  row = current.rows[0] ?? row;

  if (row.withdrawal_id && (row.status === 'CREDIT_PENDING' || row.status === 'PAYOUT_PENDING')) {
    const withdrawal = await getWithdrawal(dynamicUserId, row.withdrawal_id);
    if (withdrawal?.status === 'FAILED') {
      if (row.status === 'CREDIT_PENDING') {
        await database.query(
          `
            UPDATE crypto_payments SET status = 'REFUND_PENDING',
              failure_reason = COALESCE($2, 'XOPAY_CREDIT_FAILED'), updated_at = NOW()
            WHERE id = $1 AND status = 'CREDIT_PENDING'
          `,
          [row.id, withdrawal.failureReason]
        );
      }
    } else if (
      withdrawal &&
      withdrawal.status === 'COMPLETED' &&
      (row.status === 'CREDIT_PENDING' || row.status === 'PAYOUT_PENDING') &&
      checkout?.id
    ) {
      if (checkout.status === 'COMPLETED') {
        await database.query(
          `
            UPDATE crypto_payments
            SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND status IN ('CREDIT_PENDING', 'PAYOUT_PENDING')
          `,
          [row.id]
        );
      } else {
        if (canPayoutCryptoPayment(row.status, withdrawal.status)) {
          await database.query(
            `
              UPDATE crypto_payments SET status = 'PAYOUT_PENDING', updated_at = NOW()
              WHERE id = $1 AND status = 'CREDIT_PENDING'
            `,
            [row.id]
          );
        }
        try {
          const payout = await requestXopayCryptoPayout(
            checkout.id,
            withdrawal.id
          );
          checkout = payout;
          if (payout.status === 'RESOLUTION_PENDING') {
            await database.query(
              `
                UPDATE crypto_payments
                SET status = 'RESOLUTION_PENDING', updated_at = NOW()
                WHERE id = $1 AND status = 'PAYOUT_PENDING'
              `,
              [row.id]
            );
          } else if (payout.status === 'COMPLETED') {
            await database.query(
              `
                UPDATE crypto_payments
                SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
                WHERE id = $1 AND status IN ('PAYOUT_PENDING', 'RESOLUTION_PENDING')
              `,
              [row.id]
            );
          }
        } catch {
          throw new CryptoPaymentError(
            503,
            'Merchant payout remains pending. XoPay settlement will be retried on the next status check.'
          );
        }
      }
    }
  }

  const finalResult = await database.query<CryptoPaymentRow>(
    'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
    [row.id]
  );
  row = finalResult.rows[0] ?? row;
  return { payment: mapCryptoPayment(row, checkout), checkout };
}

export async function getCryptoPayment(
  dynamicUserId: string,
  paymentId: string
) {
  return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
}

export async function listCryptoPayments(dynamicUserId: string) {
  const result = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1
      ORDER BY created_at DESC
      LIMIT 50
    `,
    [dynamicUserId]
  );
  return result.rows.map((row) => mapCryptoPayment(row));
}

async function verifyLockReceipt(
  row: CryptoPaymentRow,
  transactionHash: string
): Promise<void> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !row.dooit_payment_id) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT lock transaction hash');
  }
  const fundingAuthorization = row.funding_authorization as unknown as {
    chainId: string;
    contractAddress: string;
    fundingTerms: Record<string, string>;
  };
  const configuration = cryptoDaspConfiguration();
  if (
    Number(fundingAuthorization.chainId) !== configuration.chainId ||
    fundingAuthorization.contractAddress.toLowerCase() !==
      configuration.contractAddress.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'DOOIT funding authorization uses an unexpected chain or contract');
  }
  const receipt = await getDooitPublicClient().getTransactionReceipt({
    hash: transactionHash as Hex
  });
  if (receipt.status !== 'success') {
    await database.query(
      `
        UPDATE crypto_payments SET status = 'FAILED',
          failure_reason = 'USDC_LOCK_REVERTED', updated_at = NOW()
        WHERE id = $1 AND status = 'LOCK_PENDING'
      `,
      [row.id]
    );
    throw new CryptoPaymentError(409, 'USDC lock transaction failed');
  }
  if (receipt.from.toLowerCase() !== row.funding_wallet.toLowerCase()) {
    throw new CryptoPaymentError(409, 'Lock transaction was not signed by the funding wallet');
  }

  const expectedPaymentId = row.dooit_payment_id.toLowerCase();
  const expectedTermsHash = fundingAuthorization.fundingTerms.termsHash?.toLowerCase();
  const match = receipt.logs.some((log) => {
    if (log.address.toLowerCase() !== fundingAuthorization.contractAddress.toLowerCase()) {
      return false;
    }
    try {
      const decoded = decodeEventLog({
        abi: [lockEvent],
        data: log.data,
        topics: log.topics
      });
      return (
        String(decoded.args.paymentId).toLowerCase() === expectedPaymentId &&
        String(decoded.args.termsHash).toLowerCase() === expectedTermsHash &&
        String(decoded.args.fundingWallet).toLowerCase() === row.funding_wallet.toLowerCase()
      );
    } catch {
      return false;
    }
  });
  if (!match) {
    throw new CryptoPaymentError(409, 'Receipt does not contain the expected DOOIT USDC lock');
  }
}

async function verifyResolutionReceipt(
  row: CryptoPaymentRow,
  checkout: XopayCryptoCheckout,
  transactionHash: string
): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !row.dooit_payment_id) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT resolution transaction hash');
  }
  const resolution = checkout.resolution;
  const fundingAuthorization = row.funding_authorization as unknown as {
    chainId: string;
    contractAddress: string;
    fundingTerms: Record<string, string>;
  };
  const fundingTerms = fundingAuthorization.fundingTerms;
  if (
    !resolution ||
    resolution.fact.paymentId.toLowerCase() !== row.dooit_payment_id.toLowerCase() ||
    resolution.fact.termsHash.toLowerCase() !== fundingTerms.termsHash?.toLowerCase() ||
    resolution.fact.executionTermsHash.toLowerCase() !== fundingTerms.executionTermsHash?.toLowerCase() ||
    resolution.fact.fiatAmount !== row.fiat_amount ||
    resolution.authorization.paymentId.toLowerCase() !== row.dooit_payment_id.toLowerCase() ||
    resolution.authorization.termsHash.toLowerCase() !== fundingTerms.termsHash?.toLowerCase() ||
    resolution.authorization.pspFactDigest.toLowerCase() === `0x${'0'.repeat(64)}` ||
    resolution.authorization.outcome !== 'RELEASE' ||
    resolution.fact.factClass !== 'SUCCESS' ||
    !fundingTerms.assetReleaseRecipient ||
    !fundingTerms.grossLockedAssetAmount
  ) {
    throw new CryptoPaymentError(409, 'DOOIT resolution does not match the authorized Crypto Pay quote');
  }

  const configuration = cryptoDaspConfiguration();
  if (
    Number(fundingAuthorization.chainId) !== configuration.chainId ||
    fundingAuthorization.contractAddress.toLowerCase() !==
      configuration.contractAddress.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'DOOIT resolution uses an unexpected chain or contract');
  }
  const receipt = await getDooitPublicClient().getTransactionReceipt({
    hash: transactionHash as Hex
  });
  if (receipt.status !== 'success') {
    throw new CryptoPaymentError(409, 'DOOIT resolution transaction failed');
  }
  if (receipt.from.toLowerCase() !== row.funding_wallet.toLowerCase()) {
    throw new CryptoPaymentError(409, 'Resolution transaction was not submitted by the funding wallet');
  }
  const matchingLog = receipt.logs.find((log) => {
    if (log.address.toLowerCase() !== fundingAuthorization.contractAddress.toLowerCase()) {
      return false;
    }
    try {
      const decoded = decodeEventLog({
        abi: [resolvedEvent],
        data: log.data,
        topics: log.topics
      });
      return (
        decoded.eventName === 'PaymentResolved' &&
        decoded.args.paymentId.toLowerCase() === row.dooit_payment_id!.toLowerCase() &&
        decoded.args.termsHash.toLowerCase() === fundingTerms.termsHash?.toLowerCase() &&
        decoded.args.basisDigest.toLowerCase() === resolution.authorization.pspFactDigest.toLowerCase() &&
        Number(decoded.args.basis) === 0 &&
        Number(decoded.args.outcome) === 0 &&
        decoded.args.amount === BigInt(fundingTerms.grossLockedAssetAmount) &&
        decoded.args.recipient.toLowerCase() === fundingTerms.assetReleaseRecipient.toLowerCase()
      );
    } catch {
      return false;
    }
  });
  if (!matchingLog) {
    throw new CryptoPaymentError(409, 'Receipt does not contain the expected DOOIT USDC release');
  }
  const decoded = decodeEventLog({
    abi: [resolvedEvent],
    data: matchingLog.data,
    topics: matchingLog.topics
  });
  return decoded.args.deliveredDirectly;
}

async function verifyEmergencyExitReceipt(
  row: CryptoPaymentRow,
  transactionHash: string
): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !row.dooit_payment_id) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT emergency-exit transaction hash');
  }
  const fundingAuthorization = row.funding_authorization as unknown as {
    chainId: string;
    contractAddress: string;
    fundingTerms: Record<string, string>;
  };
  const fundingTerms = fundingAuthorization.fundingTerms;
  if (!fundingTerms.refundRecipient || !fundingTerms.grossLockedAssetAmount) {
    throw new CryptoPaymentError(409, 'DOOIT refund terms are unavailable');
  }

  const configuration = cryptoDaspConfiguration();
  if (
    Number(fundingAuthorization.chainId) !== configuration.chainId ||
    fundingAuthorization.contractAddress.toLowerCase() !==
      configuration.contractAddress.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'DOOIT emergency exit uses an unexpected chain or contract');
  }
  const receipt = await getDooitPublicClient().getTransactionReceipt({
    hash: transactionHash as Hex
  });
  if (receipt.status !== 'success') {
    throw new CryptoPaymentError(409, 'DOOIT emergency-exit transaction failed');
  }
  const matchingLog = receipt.logs.find((log) => {
    if (log.address.toLowerCase() !== fundingAuthorization.contractAddress.toLowerCase()) {
      return false;
    }
    try {
      const decoded = decodeEventLog({
        abi: [resolvedEvent],
        data: log.data,
        topics: log.topics
      });
      return (
        decoded.eventName === 'PaymentResolved' &&
        decoded.args.paymentId.toLowerCase() === row.dooit_payment_id!.toLowerCase() &&
        decoded.args.termsHash.toLowerCase() === fundingTerms.termsHash?.toLowerCase() &&
        Number(decoded.args.basis) === 3 &&
        Number(decoded.args.outcome) === 1 &&
        decoded.args.amount === BigInt(fundingTerms.grossLockedAssetAmount) &&
        decoded.args.recipient.toLowerCase() === fundingTerms.refundRecipient.toLowerCase()
      );
    } catch {
      return false;
    }
  });
  if (!matchingLog) {
    throw new CryptoPaymentError(409, 'Receipt does not contain the expected DOOIT emergency refund');
  }
  const decoded = decodeEventLog({
    abi: [resolvedEvent],
    data: matchingLog.data,
    topics: matchingLog.topics
  });
  return decoded.args.deliveredDirectly;
}

async function verifyRefundClaimReceipt(
  row: CryptoPaymentRow,
  transactionHash: string,
  minimumClaimAmount: bigint
): Promise<string[]> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash) || !row.dooit_payment_id) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT refund-claim transaction hash');
  }
  const fundingAuthorization = row.funding_authorization as unknown as {
    chainId: string;
    contractAddress: string;
    fundingTerms: Record<string, string>;
  };
  const refundRecipient = fundingAuthorization.fundingTerms.refundRecipient;
  if (!refundRecipient || !row.refund_transaction_hash) {
    throw new CryptoPaymentError(409, 'DOOIT refund claim terms are unavailable');
  }

  const configuration = cryptoDaspConfiguration();
  if (
    Number(fundingAuthorization.chainId) !== configuration.chainId ||
    fundingAuthorization.contractAddress.toLowerCase() !==
      configuration.contractAddress.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'DOOIT refund claim uses an unexpected chain or contract');
  }
  const client = getDooitPublicClient();
  const [claimReceipt, refundReceipt] = await Promise.all([
    client.getTransactionReceipt({ hash: transactionHash as Hex }),
    client.getTransactionReceipt({ hash: row.refund_transaction_hash as Hex })
  ]);
  if (claimReceipt.status !== 'success') {
    throw new CryptoPaymentError(409, 'DOOIT refund-claim transaction failed');
  }
  if (refundReceipt.status !== 'success') {
    throw new CryptoPaymentError(409, 'DOOIT emergency refund transaction failed');
  }
  if (
    claimReceipt.from.toLowerCase() !== refundRecipient.toLowerCase() ||
    claimReceipt.blockNumber < refundReceipt.blockNumber ||
    (claimReceipt.blockNumber === refundReceipt.blockNumber &&
      claimReceipt.transactionIndex <= refundReceipt.transactionIndex)
  ) {
    throw new CryptoPaymentError(409, 'Refund claim was not submitted by the refund wallet after the emergency refund');
  }

  const matchingLog = claimReceipt.logs.find((log) => {
    if (log.address.toLowerCase() !== fundingAuthorization.contractAddress.toLowerCase()) {
      return false;
    }
    try {
      const decoded = decodeEventLog({
        abi: [claimedEvent],
        data: log.data,
        topics: log.topics
      });
      return (
        decoded.eventName === 'Claimed' &&
        decoded.args.account.toLowerCase() === refundRecipient.toLowerCase() &&
        decoded.args.recipient.toLowerCase() === refundRecipient.toLowerCase() &&
        decoded.args.amount >= minimumClaimAmount
      );
    } catch {
      return false;
    }
  });
  if (!matchingLog) {
    throw new CryptoPaymentError(409, 'Receipt does not contain the expected DOOIT refund claim');
  }

  const includedPaymentIds: string[] = [];
  const claimablePayments = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND funding_wallet = $2
        AND status = 'REFUND_CLAIMABLE'
      ORDER BY created_at
    `,
    [row.dynamic_user_id, row.funding_wallet]
  );
  let expectedClaimableAmount = 0n;
  for (const candidate of claimablePayments.rows) {
    if (!candidate.refund_transaction_hash) {
      continue;
    }
    const candidateAuthorization = candidate.funding_authorization as unknown as {
      contractAddress: string;
    } | null;
    if (
      !candidateAuthorization ||
      candidateAuthorization.contractAddress.toLowerCase() !==
        fundingAuthorization.contractAddress.toLowerCase()
    ) {
      continue;
    }
    const candidateReceipt = await client.getTransactionReceipt({
      hash: candidate.refund_transaction_hash as Hex
    });
    if (
      candidateReceipt.status === 'success' &&
      (candidateReceipt.blockNumber < claimReceipt.blockNumber ||
        (candidateReceipt.blockNumber === claimReceipt.blockNumber &&
          candidateReceipt.transactionIndex < claimReceipt.transactionIndex))
    ) {
      includedPaymentIds.push(candidate.id);
      expectedClaimableAmount += BigInt(candidate.asset_amount);
    }
  }
  if (
    !includedPaymentIds.includes(row.id) ||
    expectedClaimableAmount === 0n
  ) {
    throw new CryptoPaymentError(409, 'This refund was not included in the DOOIT claim');
  }
  const decodedClaim = decodeEventLog({
    abi: [claimedEvent],
    data: matchingLog.data,
    topics: matchingLog.topics
  });
  if (decodedClaim.args.amount < expectedClaimableAmount) {
    throw new CryptoPaymentError(409, 'DOOIT claim amount does not cover the pending refunds');
  }
  return includedPaymentIds;
}

async function beginCustomerCredit(
  row: CryptoPaymentRow
): Promise<CryptoPaymentRow> {
  if (row.withdrawal_id) {
    return row;
  }
  if (row.status !== 'CREDIT_PENDING' || !row.lock_transaction_hash) {
    throw new CryptoPaymentError(409, 'DOOIT lock must be confirmed before IDR credit');
  }
  const withdrawal = await createWithdrawal(
    row.dynamic_user_id,
    row.customer_email,
    BigInt(row.fiat_amount),
    `crypto-pay:${row.id}`
  );
  await database.query(
    'UPDATE crypto_payments SET withdrawal_id = $2, updated_at = NOW() WHERE id = $1 AND withdrawal_id IS NULL',
    [row.id, withdrawal.id]
  );
  await processWithdrawalById(withdrawal.id);
  const updated = await database.query<CryptoPaymentRow>(
    'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
    [row.id]
  );
  return updated.rows[0] ?? row;
}

export async function confirmCryptoLock(
  dynamicUserId: string,
  paymentId: string,
  transactionHash: string
) {
  if (!uuidPattern.test(paymentId)) {
    throw new CryptoPaymentError(400, 'Invalid Crypto Pay ID');
  }
  const found = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  const row = found.rows[0];
  if (!row || !row.dooit_payment_id || !row.funding_authorization) {
    throw new CryptoPaymentError(404, 'DOOIT lock authorization not found');
  }
  if (row.status === 'CREDIT_PENDING' && row.lock_transaction_hash === transactionHash) {
    return mapCryptoPayment(await beginCustomerCredit(row));
  }
  if (row.status !== 'LOCK_PENDING') {
    throw new CryptoPaymentError(409, 'Crypto Pay is not awaiting the USDC lock');
  }

  await verifyLockReceipt(row, transactionHash);
  const kit = createDaspKit();
  await callDooitWithScope(
    'payments:read',
    () => kit.reportChainTransaction(
      row.dooit_payment_id!,
      { operation: 'LOCK', transactionHash },
      `indorax-cryptopay:${row.id}:lock`
    )
  );
  const payment = await callDooitWithScope(
    'payments:read',
    () => kit.getPayment(row.dooit_payment_id!)
  );
  if (payment.custodyState !== 'LOCKED') {
    throw new CryptoPaymentError(503, 'DOOIT has not confirmed the USDC lock');
  }
  await requireDaspLifecycleAcknowledgements(
    kit,
    row.dooit_payment_id,
    daspLockAcknowledgements
  );
  const updated = await database.query<CryptoPaymentRow>(
    `
      UPDATE crypto_payments
      SET status = 'CREDIT_PENDING', lock_transaction_hash = $2, updated_at = NOW()
      WHERE id = $1 AND status = 'LOCK_PENDING'
      RETURNING *
    `,
    [row.id, transactionHash]
  );
  const creditRow = updated.rows[0];
  if (!creditRow) {
    const latest = await database.query<CryptoPaymentRow>(
      'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
      [row.id]
    );
    if (!latest.rows[0]) {
      throw new CryptoPaymentError(404, 'Crypto Pay payment not found');
    }
    return mapCryptoPayment(await beginCustomerCredit(latest.rows[0]));
  }
  return mapCryptoPayment(await beginCustomerCredit(creditRow));
}

export async function confirmCryptoResolution(
  dynamicUserId: string,
  paymentId: string,
  transactionHash: string
) {
  if (!uuidPattern.test(paymentId)) {
    throw new CryptoPaymentError(400, 'Invalid Crypto Pay ID');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT resolution transaction hash');
  }
  const found = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  const row = found.rows[0];
  if (!row || !row.checkout_id || !row.dooit_payment_id || !row.funding_authorization) {
    throw new CryptoPaymentError(404, 'DOOIT resolution authorization not found');
  }
  if (row.resolution_transaction_hash &&
    row.resolution_transaction_hash.toLowerCase() !== transactionHash.toLowerCase()) {
    throw new CryptoPaymentError(409, 'A different DOOIT resolution transaction is already recorded');
  }
  if (row.status === 'COMPLETED') {
    return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
  }
  if (row.status !== 'RESOLUTION_PENDING') {
    throw new CryptoPaymentError(409, 'Crypto Pay is not awaiting DOOIT resolution');
  }

  const checkout = await getXopayCryptoCheckout(row.checkout_id);
  if (
    (checkout.status !== 'RESOLUTION_PENDING' && checkout.status !== 'COMPLETED') ||
    !checkout.resolution
  ) {
    throw new CryptoPaymentError(409, 'XoPay has not provided the accepted DOOIT resolution');
  }
  const deliveredDirectly = await verifyResolutionReceipt(row, checkout, transactionHash);

  if (!row.resolution_transaction_hash) {
    const savedHash = await database.query<CryptoPaymentRow>(
      `
        UPDATE crypto_payments
        SET resolution_transaction_hash = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'RESOLUTION_PENDING'
          AND resolution_transaction_hash IS NULL
        RETURNING *
      `,
      [row.id, transactionHash]
    );
    if (!savedHash.rows[0]) {
      const current = await database.query<CryptoPaymentRow>(
        'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
        [row.id]
      );
      if (
        !current.rows[0]?.resolution_transaction_hash ||
        current.rows[0].resolution_transaction_hash.toLowerCase() !== transactionHash.toLowerCase()
      ) {
        throw new CryptoPaymentError(409, 'A different DOOIT resolution transaction is already recorded');
      }
    }
  }

  const kit = createDaspKit();
  await callDooitWithScope(
    'payments:read',
    () => kit.reportChainTransaction(
      row.dooit_payment_id!,
      { operation: 'RESOLVE', transactionHash },
      `indorax-cryptopay:${row.id}:resolve`
    )
  );
  const payment = await callDooitWithScope(
    'payments:read',
    () => kit.getPayment(row.dooit_payment_id!)
  );
  if (payment.custodyState !== 'RELEASED') {
    throw new CryptoPaymentError(503, 'DOOIT has not confirmed the USDC release');
  }
  await requireDaspLifecycleAcknowledgements(
    kit,
    row.dooit_payment_id,
    deliveredDirectly
      ? daspResolutionAcknowledgements
      : daspResolutionClaimableAcknowledgements
  );

  const completedCheckout = await getXopayCryptoCheckout(row.checkout_id);
  if (completedCheckout.status !== 'COMPLETED') {
    throw new CryptoPaymentError(503, 'DOOIT resolution is confirmed; XoPay completion is still pending');
  }
  const updated = await database.query<CryptoPaymentRow>(
    `
      UPDATE crypto_payments
      SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
      WHERE id = $1 AND status = 'RESOLUTION_PENDING'
      RETURNING *
    `,
    [row.id]
  );
  const finalRow = updated.rows[0] ?? (await database.query<CryptoPaymentRow>(
    'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
    [row.id]
  )).rows[0] ?? row;
  return mapCryptoPayment(finalRow, completedCheckout);
}

export async function confirmCryptoRefund(
  dynamicUserId: string,
  paymentId: string,
  transactionHash: string
) {
  if (!uuidPattern.test(paymentId)) {
    throw new CryptoPaymentError(400, 'Invalid Crypto Pay ID');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT emergency-exit transaction hash');
  }
  const found = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  const row = found.rows[0];
  if (!row || !row.checkout_id || !row.dooit_payment_id || !row.funding_authorization) {
    throw new CryptoPaymentError(404, 'DOOIT refund authorization not found');
  }
  if (
    row.refund_transaction_hash &&
    row.refund_transaction_hash.toLowerCase() !== transactionHash.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'A different DOOIT refund transaction is already recorded');
  }
  if (row.status === 'REFUNDED') {
    return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
  }
  if (
    row.status === 'REFUND_CLAIMABLE' &&
    row.refund_transaction_hash?.toLowerCase() === transactionHash.toLowerCase()
  ) {
    return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
  }
  if (row.status !== 'REFUND_PENDING' || !row.withdrawal_id) {
    throw new CryptoPaymentError(409, 'Crypto Pay is not awaiting a DOOIT emergency refund');
  }

  const withdrawal = await getWithdrawal(dynamicUserId, row.withdrawal_id);
  if (withdrawal?.status !== 'FAILED') {
    throw new CryptoPaymentError(409, 'XoPay credit failure has not been confirmed');
  }
  const checkout = await getXopayCryptoCheckout(row.checkout_id);
  if (
    (checkout.status !== 'AUTHORIZED' && checkout.status !== 'FAILED') ||
    checkout.paymentId !== row.dooit_payment_id
  ) {
    throw new CryptoPaymentError(409, 'XoPay payout state is not safe for an automatic refund');
  }
  const deliveredDirectly = await verifyEmergencyExitReceipt(row, transactionHash);

  if (!row.refund_transaction_hash) {
    const savedHash = await database.query<CryptoPaymentRow>(
      `
        UPDATE crypto_payments
        SET refund_transaction_hash = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'REFUND_PENDING'
          AND refund_transaction_hash IS NULL
        RETURNING *
      `,
      [row.id, transactionHash]
    );
    if (!savedHash.rows[0]) {
      const current = await database.query<CryptoPaymentRow>(
        'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
        [row.id]
      );
      if (
        !current.rows[0]?.refund_transaction_hash ||
        current.rows[0].refund_transaction_hash.toLowerCase() !== transactionHash.toLowerCase()
      ) {
        throw new CryptoPaymentError(409, 'A different DOOIT refund transaction is already recorded');
      }
    }
  }

  const kit = createDaspKit();
  await callDooitWithScope(
    'payments:read',
    () => kit.reportChainTransaction(
      row.dooit_payment_id!,
      { operation: 'RESOLVE', transactionHash },
      `indorax-cryptopay:${row.id}:refund`
    )
  );
  const payment = await callDooitWithScope(
    'payments:read',
    () => kit.getPayment(row.dooit_payment_id!)
  );
  if (payment.custodyState !== 'REFUNDED') {
    throw new CryptoPaymentError(503, 'DOOIT has not confirmed the USDC refund');
  }
  await requireDaspLifecycleAcknowledgements(
    kit,
    row.dooit_payment_id,
    deliveredDirectly
      ? daspRefundAcknowledgements
      : daspRefundClaimableAcknowledgements
  );

  const failedCheckout = await getXopayCryptoCheckout(row.checkout_id);
  if (failedCheckout.status !== 'FAILED') {
    throw new CryptoPaymentError(503, 'DOOIT refund is confirmed; XoPay checkout closure is still pending');
  }
  const updated = await database.query<CryptoPaymentRow>(
    `
      UPDATE crypto_payments
      SET status = $2,
        completed_at = CASE WHEN $2 = 'REFUNDED' THEN NOW() ELSE NULL END,
        updated_at = NOW()
      WHERE id = $1 AND status = 'REFUND_PENDING'
      RETURNING *
    `,
    [row.id, deliveredDirectly ? 'REFUNDED' : 'REFUND_CLAIMABLE']
  );
  const finalRow = updated.rows[0] ?? (await database.query<CryptoPaymentRow>(
    'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
    [row.id]
  )).rows[0] ?? row;
  return mapCryptoPayment(finalRow, failedCheckout);
}

export async function confirmCryptoRefundClaim(
  dynamicUserId: string,
  paymentId: string,
  transactionHash: string
) {
  if (!uuidPattern.test(paymentId)) {
    throw new CryptoPaymentError(400, 'Invalid Crypto Pay ID');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
    throw new CryptoPaymentError(400, 'Invalid DOOIT refund-claim transaction hash');
  }
  const found = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  const row = found.rows[0];
  if (!row || !row.funding_authorization) {
    throw new CryptoPaymentError(404, 'DOOIT refund claim authorization not found');
  }
  if (
    row.refund_claim_transaction_hash &&
    row.refund_claim_transaction_hash.toLowerCase() !== transactionHash.toLowerCase()
  ) {
    throw new CryptoPaymentError(409, 'A different DOOIT refund claim is already recorded');
  }
  if (
    row.status === 'REFUNDED' &&
    row.refund_claim_transaction_hash?.toLowerCase() === transactionHash.toLowerCase()
  ) {
    return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
  }
  if (row.status === 'REFUNDED') {
    throw new CryptoPaymentError(409, 'USDC refund has already been completed');
  }
  if (row.status !== 'REFUND_CLAIMABLE') {
    throw new CryptoPaymentError(409, 'Crypto Pay is not awaiting a DOOIT refund claim');
  }

  const fundingTerms = (row.funding_authorization as unknown as {
    fundingTerms: Record<string, string>;
  }).fundingTerms;
  const refundRecipient = fundingTerms.refundRecipient;
  if (!refundRecipient || !fundingTerms.grossLockedAssetAmount) {
    throw new CryptoPaymentError(409, 'DOOIT refund claim terms are unavailable');
  }
  const includedPaymentIds = await verifyRefundClaimReceipt(
    row,
    transactionHash,
    BigInt(fundingTerms.grossLockedAssetAmount)
  );

  const updated = await database.query<CryptoPaymentRow>(
    `
      UPDATE crypto_payments
      SET status = 'REFUNDED',
        refund_claim_transaction_hash = $2,
        completed_at = NOW(),
        updated_at = NOW()
      WHERE id = ANY($1::uuid[]) AND status = 'REFUND_CLAIMABLE'
      RETURNING *
    `,
    [includedPaymentIds, transactionHash]
  );
  if (!updated.rows.some((payment) => payment.id === row.id)) {
    const current = await database.query<CryptoPaymentRow>(
      'SELECT * FROM crypto_payments WHERE id = $1 LIMIT 1',
      [row.id]
    );
    if (
      current.rows[0]?.status !== 'REFUNDED' ||
      current.rows[0]?.refund_claim_transaction_hash?.toLowerCase() !== transactionHash.toLowerCase()
    ) {
      throw new CryptoPaymentError(409, 'DOOIT refund claim could not be recorded');
    }
  }
  return (await refreshCryptoPayment(dynamicUserId, paymentId)).payment;
}

export async function failCryptoPayment(
  dynamicUserId: string,
  paymentId: string,
  reason: 'WALLET_REJECTED' | 'USDC_LOCK_REVERTED',
  transactionHash?: string
) {
  const found = await database.query<CryptoPaymentRow>(
    `
      SELECT * FROM crypto_payments
      WHERE dynamic_user_id = $1 AND id = $2
      LIMIT 1
    `,
    [dynamicUserId, paymentId]
  );
  const row = found.rows[0];
  if (!row) {
    throw new CryptoPaymentError(404, 'Crypto Pay payment not found');
  }
  if (row.status === 'FAILED') {
    return mapCryptoPayment(row);
  }
  if (
    row.status === 'COMPLETED' ||
    row.status === 'REFUNDED' ||
    row.status === 'REFUND_PENDING' ||
    row.status === 'REFUND_CLAIMABLE' ||
    row.status === 'CREDIT_PENDING' ||
    row.status === 'PAYOUT_PENDING'
  ) {
    throw new CryptoPaymentError(409, 'Crypto Pay can no longer be failed at this stage');
  }
  if (row.dooit_payment_id) {
    const payment = await callDooitWithScope(
      'payments:read',
      () => createDaspKit().getPayment(row.dooit_payment_id!)
    );
    if (payment.custodyState === 'LOCKED') {
      throw new CryptoPaymentError(409, 'DOOIT confirms the USDC lock; Crypto Pay cannot be failed');
    }
  }
  if (reason === 'USDC_LOCK_REVERTED') {
    if (!transactionHash || !/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
      throw new CryptoPaymentError(400, 'A reverted lock transaction hash is required');
    }
    const receipt = await getDooitPublicClient().getTransactionReceipt({
      hash: transactionHash as Hex
    });
    if (receipt.status !== 'reverted') {
      throw new CryptoPaymentError(409, 'The submitted transaction has not been confirmed as reverted');
    }
  }
  const updated = await database.query<CryptoPaymentRow>(
    `
      UPDATE crypto_payments
      SET status = 'FAILED', failure_reason = $2, updated_at = NOW()
      WHERE id = $1 AND status NOT IN ('COMPLETED', 'FAILED')
      RETURNING *
    `,
    [row.id, reason]
  );
  return mapCryptoPayment(updated.rows[0] ?? row);
}
