import type { PoolClient } from 'pg';
import { database, inTransaction } from '../database/client.js';
import type { TransactionOrigin } from '../database/transaction-origin.js';
import {
  getXopayDepositConfig,
  sendXopayDeposit,
  XopayDepositError
} from '../withdrawals/xopay-client.js';

const maxPostgresBigint = 9_223_372_036_854_775_807n;

export type DepositStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

export class DepositError extends Error {
  constructor(
    public readonly statusCode: 403 | 409 | 503,
    message: string
  ) {
    super(message);
  }
}

interface DepositRow {
  id: string;
  account_id: string;
  owner_account_id: string;
  customer_email: string;
  amount: string;
  origin: TransactionOrigin;
  idempotency_key: string;
  status: DepositStatus;
  attempts: number;
  next_attempt_at: Date;
  last_error: string | null;
  failure_reason: string | null;
  created_at: Date;
  completed_at: Date | null;
}

interface WalletRow {
  id: string;
  account_id: string;
  available_balance: string;
  reserved_balance: string;
}

function mapDeposit(row: DepositRow) {
  return {
    id: row.id,
    origin: row.origin,
    amount: Number(BigInt(row.amount)),
    currency: 'IDR',
    status: row.status,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    failureReason: row.failure_reason
  };
}

async function lockDeposit(
  client: PoolClient,
  depositId: string
): Promise<DepositRow | null> {
  const result = await client.query<DepositRow>(
    'SELECT * FROM idr_deposits WHERE id = $1 FOR UPDATE',
    [depositId]
  );

  return result.rows[0] ?? null;
}

async function findExistingDeposit(
  client: PoolClient,
  accountId: string,
  idempotencyKey: string
): Promise<DepositRow | null> {
  const result = await client.query<DepositRow>(
    `
      SELECT *
      FROM idr_deposits
      WHERE account_id = $1 AND idempotency_key = $2
      FOR UPDATE
    `,
    [accountId, idempotencyKey]
  );

  return result.rows[0] ?? null;
}

function verifyReplay(
  existing: DepositRow,
  email: string,
  amount: bigint,
  origin: TransactionOrigin
): DepositRow {
  if (
    existing.customer_email !== email ||
    BigInt(existing.amount) !== amount ||
    existing.origin !== origin
  ) {
    throw new DepositError(
      409,
      'Idempotency-Key was already used with different deposit details'
    );
  }

  return existing;
}

export async function createDeposit(
  dynamicUserId: string,
  email: string,
  amount: bigint,
  idempotencyKey: string,
  origin: TransactionOrigin = 'INDORAX'
): Promise<DepositRow> {
  return inTransaction(async (client) => {
    const accountResult = await client.query<{
      id: string;
      role: 'OWNER' | 'USER';
    }>(
      `
        SELECT id, role
        FROM accounts
        WHERE dynamic_user_id = $1
      `,
      [dynamicUserId]
    );
    const account = accountResult.rows[0];

    if (!account) {
      throw new DepositError(
        409,
        'Synchronize your Indorax account before depositing'
      );
    }

    if (account.role === 'OWNER') {
      throw new DepositError(
        403,
        'The Indorax owner cannot deposit through the customer flow'
      );
    }

    const existing = await findExistingDeposit(
      client,
      account.id,
      idempotencyKey
    );

    if (existing) {
      return verifyReplay(existing, email, amount, origin);
    }

    const ownerDynamicUserId =
      process.env.OWNER_DYNAMIC_USER_ID?.trim();

    if (!ownerDynamicUserId) {
      throw new DepositError(
        503,
        'Indorax owner account is not configured'
      );
    }

    if (dynamicUserId === ownerDynamicUserId) {
      throw new DepositError(
        403,
        'The Indorax owner cannot deposit through the customer flow'
      );
    }

    if (!getXopayDepositConfig(origin)) {
      throw new DepositError(
        503,
        'XoPay deposit integration is not configured'
      );
    }

    const ownerResult = await client.query<{ id: string }>(
      `
        SELECT id
        FROM accounts
        WHERE dynamic_user_id = $1 AND role = 'OWNER'
      `,
      [ownerDynamicUserId]
    );
    const owner = ownerResult.rows[0];

    if (!owner) {
      throw new DepositError(
        409,
        'Synchronize the Indorax owner account before depositing'
      );
    }

    if (account.id === owner.id) {
      throw new DepositError(
        403,
        'The Indorax owner cannot deposit through the customer flow'
      );
    }

    const walletsResult = await client.query<{ account_id: string }>(
      `
        SELECT account_id
        FROM idr_wallets
        WHERE account_id = ANY($1::UUID[])
      `,
      [[account.id, owner.id]]
    );

    if (walletsResult.rows.length !== 2) {
      throw new DepositError(
        409,
        'Synchronize both Indorax wallets before depositing'
      );
    }

    const insert = await client.query<DepositRow>(
      `
        INSERT INTO idr_deposits (
          account_id,
          owner_account_id,
          customer_email,
          amount,
          idempotency_key,
          origin
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (account_id, idempotency_key) DO NOTHING
        RETURNING *
      `,
      [
        account.id,
        owner.id,
        email,
        amount.toString(),
        idempotencyKey,
        origin
      ]
    );
    const deposit = insert.rows[0];

    if (!deposit) {
      const replay = await findExistingDeposit(
        client,
        account.id,
        idempotencyKey
      );

      if (!replay) {
        throw new Error('Idempotent deposit record was not found');
      }

      return verifyReplay(replay, email, amount, origin);
    }

    return deposit;
  });
}

export async function getDeposit(
  dynamicUserId: string,
  depositId: string
): Promise<ReturnType<typeof mapDeposit> | null> {
  const result = await database.query<DepositRow>(
    `
      SELECT deposit.*
      FROM idr_deposits deposit
      JOIN accounts account ON account.id = deposit.account_id
      WHERE account.dynamic_user_id = $1 AND deposit.id = $2
    `,
    [dynamicUserId, depositId]
  );
  const row = result.rows[0];

  return row ? mapDeposit(row) : null;
}

export async function listDeposits(
  dynamicUserId: string
): Promise<ReturnType<typeof mapDeposit>[]> {
  const result = await database.query<DepositRow>(
    `
      SELECT deposit.*
      FROM idr_deposits deposit
      JOIN accounts account ON account.id = deposit.account_id
      WHERE account.dynamic_user_id = $1
      ORDER BY deposit.created_at DESC
      LIMIT 50
    `,
    [dynamicUserId]
  );

  return result.rows.map(mapDeposit);
}

export async function listPendingDeposits(
  dynamicUserId: string,
  origin: TransactionOrigin
): Promise<ReturnType<typeof mapDeposit>[]> {
  const result = await database.query<DepositRow>(
    `
      SELECT deposit.*
      FROM idr_deposits deposit
      JOIN accounts account ON account.id = deposit.account_id
      WHERE account.dynamic_user_id = $1
        AND deposit.origin = $2
        AND deposit.status IN ('PENDING', 'PROCESSING')
      ORDER BY deposit.created_at ASC
      LIMIT 50
    `,
    [dynamicUserId, origin]
  );

  return result.rows.map(mapDeposit);
}

async function claimDeposits(
  limit: number,
  depositId?: string
): Promise<DepositRow[]> {
  const requestedFilter = depositId ? 'id = $2 AND' : '';
  const values = depositId ? [limit, depositId] : [limit];
  const result = await database.query<DepositRow>(
    `
      WITH candidates AS (
        SELECT id
        FROM idr_deposits
        WHERE ${requestedFilter}
          (
            (status = 'PENDING' AND next_attempt_at <= NOW())
            OR (status = 'PROCESSING' AND lease_until <= NOW())
          )
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1
      )
      UPDATE idr_deposits deposit
      SET
        status = 'PROCESSING',
        attempts = attempts + 1,
        lease_until = NOW() + INTERVAL '60 seconds',
        updated_at = NOW()
      FROM candidates
      WHERE deposit.id = candidates.id
      RETURNING deposit.*
    `,
    values
  );

  return result.rows;
}

async function setRetry(
  deposit: DepositRow,
  errorCode: string
): Promise<void> {
  const delayMs = Math.min(
    5_000 * 2 ** Math.min(deposit.attempts, 6),
    300_000
  );

  await database.query(
    `
      UPDATE idr_deposits
      SET
        status = 'PENDING',
        next_attempt_at = $2,
        lease_until = NULL,
        last_error = $3,
        updated_at = NOW()
      WHERE id = $1 AND status = 'PROCESSING'
    `,
    [
      deposit.id,
      new Date(Date.now() + delayMs),
      errorCode
    ]
  );
}

async function lockSettlementWallets(
  client: PoolClient,
  deposit: DepositRow
): Promise<{ customer: WalletRow; owner: WalletRow }> {
  const result = await client.query<WalletRow>(
    `
      SELECT id, account_id, available_balance, reserved_balance
      FROM idr_wallets
      WHERE account_id = ANY($1::UUID[])
      ORDER BY account_id
      FOR UPDATE
    `,
    [[deposit.account_id, deposit.owner_account_id]]
  );
  const wallets = new Map(
    result.rows.map((wallet) => [wallet.account_id, wallet])
  );
  const customer = wallets.get(deposit.account_id);
  const owner = wallets.get(deposit.owner_account_id);

  if (!customer || !owner) {
    throw new Error('Indorax deposit settlement wallets are unavailable');
  }

  return { customer, owner };
}

async function completeDeposit(depositId: string): Promise<void> {
  await inTransaction(async (client) => {
    const deposit = await lockDeposit(client, depositId);

    if (!deposit || deposit.status !== 'PROCESSING') {
      return;
    }

    const { customer, owner } = await lockSettlementWallets(
      client,
      deposit
    );
    const amount = BigInt(deposit.amount);
    const customerAvailable = BigInt(customer.available_balance);
    const ownerAvailable = BigInt(owner.available_balance);
    const customerAvailableAfter = customerAvailable + amount;
    const ownerAvailableAfterCredit = ownerAvailable + amount;

    if (
      customerAvailableAfter > maxPostgresBigint ||
      ownerAvailableAfterCredit > maxPostgresBigint
    ) {
      throw new Error('Indorax deposit settlement exceeds wallet limits');
    }

    await client.query(
      `
        UPDATE idr_wallets
        SET available_balance = $2, updated_at = NOW()
        WHERE id = $1
      `,
      [customer.id, customerAvailableAfter.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id,
          deposit_id,
          entry_type,
          amount,
          available_balance_after,
          reserved_balance_after,
          reference_key
        )
        VALUES
          ($1, $2, 'CREDIT', $3, $4, $5, $6),
          ($7, $2, 'CREDIT', $3, $8, $9, $10),
          ($7, $2, 'DEBIT', $3, $11, $9, $12)
      `,
      [
        customer.id,
        deposit.id,
        amount.toString(),
        customerAvailableAfter.toString(),
        customer.reserved_balance,
        `deposit:${deposit.id}:customer-credit`,
        owner.id,
        ownerAvailableAfterCredit.toString(),
        owner.reserved_balance,
        `deposit:${deposit.id}:owner-credit`,
        ownerAvailable.toString(),
        `deposit:${deposit.id}:owner-debit`
      ]
    );
    await client.query(
      `
        UPDATE idr_deposits
        SET
          status = 'COMPLETED',
          lease_until = NULL,
          last_error = NULL,
          failure_reason = NULL,
          completed_at = NOW(),
          updated_at = NOW()
        WHERE id = $1
      `,
      [deposit.id]
    );
  });
}

async function failDeposit(
  depositId: string,
  failureReason: string
): Promise<void> {
  await database.query(
    `
      UPDATE idr_deposits
      SET
        status = 'FAILED',
        lease_until = NULL,
        last_error = NULL,
        failure_reason = $2,
        updated_at = NOW()
      WHERE id = $1 AND status = 'PROCESSING'
    `,
    [depositId, failureReason]
  );
}

async function processClaimedDeposit(
  deposit: DepositRow
): Promise<void> {
  try {
    await sendXopayDeposit({
      depositId: deposit.id,
      email: deposit.customer_email,
      amount: deposit.amount
    }, deposit.origin);
  } catch (error) {
    if (error instanceof XopayDepositError) {
      if (error.retryable) {
        await setRetry(deposit, error.code);
      } else {
        await failDeposit(deposit.id, error.code);
      }
      return;
    }

    console.error(
      '[indoraxx-api] unexpected XoPay deposit processing error',
      error
    );
    await setRetry(deposit, 'DEPOSIT_PROCESSOR_ERROR');
    return;
  }

  await completeDeposit(deposit.id);
}

export async function processDepositById(
  depositId: string
): Promise<void> {
  const [deposit] = await claimDeposits(1, depositId);

  if (deposit) {
    await processClaimedDeposit(deposit);
  }
}

let processorTimer: NodeJS.Timeout | null = null;
let processorRunning = false;

async function processPendingDeposits(): Promise<void> {
  if (
    processorRunning ||
    (!getXopayDepositConfig('INDORAX') &&
      !getXopayDepositConfig('CRYPTOPAY'))
  ) {
    return;
  }

  processorRunning = true;

  try {
    const deposits = await claimDeposits(10);

    for (const deposit of deposits) {
      try {
        await processClaimedDeposit(deposit);
      } catch (error) {
        console.error(
          '[indoraxx-api] deposit settlement failed',
          error
        );
      }
    }
  } finally {
    processorRunning = false;
  }
}

export function startDepositProcessor(): void {
  if (processorTimer) {
    return;
  }

  processorTimer = setInterval(() => {
    void processPendingDeposits().catch((error: unknown) => {
      console.error(
        '[indoraxx-api] deposit processor cycle failed',
        error
      );
    });
  }, 5_000);
  processorTimer.unref();
  void processPendingDeposits().catch((error: unknown) => {
    console.error(
      '[indoraxx-api] initial deposit processing failed',
      error
    );
  });
}

export function stopDepositProcessor(): void {
  if (processorTimer) {
    clearInterval(processorTimer);
    processorTimer = null;
  }
}
