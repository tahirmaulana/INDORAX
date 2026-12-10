import { database, inTransaction } from '../database/client.js';
import type { PoolClient } from 'pg';
import type { TransactionOrigin } from '../database/transaction-origin.js';
import {
  getXopayWithdrawalConfig,
  sendXopayWithdrawal,
  XopayWithdrawalError
} from './xopay-client.js';

const maxPostgresBigint = 9_223_372_036_854_775_807n;

export type WithdrawalStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'FAILED';

export class WithdrawalError extends Error {
  constructor(
    public readonly statusCode: 403 | 409 | 503,
    message: string
  ) {
    super(message);
  }
}

interface WithdrawalRow {
  id: string;
  account_id: string;
  owner_account_id: string;
  customer_email: string;
  amount: string;
  origin: TransactionOrigin;
  idempotency_key: string;
  status: WithdrawalStatus;
  attempts: number;
  owner_debited_at: Date | null;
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

function mapWithdrawal(row: WithdrawalRow) {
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

async function lockWithdrawal(
  client: PoolClient,
  withdrawalId: string
): Promise<WithdrawalRow | null> {
  const result = await client.query<WithdrawalRow>(
    'SELECT * FROM idr_withdrawals WHERE id = $1 FOR UPDATE',
    [withdrawalId]
  );

  return result.rows[0] ?? null;
}

async function lockWalletPair(
  client: PoolClient,
  accountId: string,
  ownerAccountId: string
): Promise<{ customer: WalletRow; owner: WalletRow }> {
  const result = await client.query<WalletRow>(
    `
      SELECT id, account_id, available_balance, reserved_balance
      FROM idr_wallets
      WHERE account_id = ANY($1::UUID[])
      ORDER BY account_id
      FOR UPDATE
    `,
    [[accountId, ownerAccountId]]
  );
  const wallets = new Map(
    result.rows.map((wallet) => [wallet.account_id, wallet])
  );
  const customer = wallets.get(accountId);
  const owner = wallets.get(ownerAccountId);

  if (!customer || !owner) {
    throw new WithdrawalError(
      409,
      'Synchronize both Indorax wallets before withdrawing'
    );
  }

  return { customer, owner };
}

async function findExistingWithdrawal(
  client: PoolClient,
  accountId: string,
  idempotencyKey: string
): Promise<WithdrawalRow | null> {
  const result = await client.query<WithdrawalRow>(
    `
      SELECT *
      FROM idr_withdrawals
      WHERE account_id = $1 AND idempotency_key = $2
      FOR UPDATE
    `,
    [accountId, idempotencyKey]
  );

  return result.rows[0] ?? null;
}

function verifyReplay(
  existing: WithdrawalRow,
  email: string,
  amount: bigint,
  origin: TransactionOrigin
): WithdrawalRow {
  if (
    existing.customer_email !== email ||
    BigInt(existing.amount) !== amount ||
    existing.origin !== origin
  ) {
    throw new WithdrawalError(
      409,
      'Idempotency-Key was already used with different withdrawal details'
    );
  }

  return existing;
}

export async function createWithdrawal(
  dynamicUserId: string,
  email: string,
  amount: bigint,
  idempotencyKey: string,
  origin: TransactionOrigin = 'INDORAX'
): Promise<WithdrawalRow> {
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
      throw new WithdrawalError(
        409,
        'Synchronize your Indorax account before withdrawing'
      );
    }

    if (account.role === 'OWNER') {
      throw new WithdrawalError(
        403,
        'The Indorax owner cannot withdraw through the customer flow'
      );
    }

    const existing = await findExistingWithdrawal(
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
      throw new WithdrawalError(
        503,
        'Indorax owner account is not configured'
      );
    }

    if (dynamicUserId === ownerDynamicUserId) {
      throw new WithdrawalError(
        403,
        'The Indorax owner cannot withdraw through the customer flow'
      );
    }

    if (!getXopayWithdrawalConfig(origin)) {
      throw new WithdrawalError(
        503,
        'XoPay withdrawal integration is not configured'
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
      throw new WithdrawalError(
        409,
        'Synchronize the Indorax owner account before withdrawing'
      );
    }

    if (account.id === owner.id) {
      throw new WithdrawalError(
        403,
        'The Indorax owner cannot withdraw through the customer flow'
      );
    }

    const { customer, owner: ownerWallet } = await lockWalletPair(
      client,
      account.id,
      owner.id
    );
    const customerAvailable = BigInt(customer.available_balance);
    const ownerReserved = BigInt(ownerWallet.reserved_balance);

    if (customerAvailable < amount) {
      throw new WithdrawalError(409, 'Insufficient available IDR balance');
    }

    if (ownerReserved + amount > maxPostgresBigint) {
      throw new WithdrawalError(
        409,
        'Indorax owner reservation exceeds the supported balance'
      );
    }

    const insert = await client.query<WithdrawalRow>(
      `
        INSERT INTO idr_withdrawals (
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
    const withdrawal = insert.rows[0];

    if (!withdrawal) {
      const replay = await findExistingWithdrawal(
        client,
        account.id,
        idempotencyKey
      );

      if (!replay) {
        throw new Error('Idempotent withdrawal record was not found');
      }

      return verifyReplay(replay, email, amount, origin);
    }

    const customerAvailableAfter = customerAvailable - amount;
    const ownerReservedAfter = ownerReserved + amount;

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
        UPDATE idr_wallets
        SET reserved_balance = $2, updated_at = NOW()
        WHERE id = $1
      `,
      [ownerWallet.id, ownerReservedAfter.toString()]
    );

    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id,
          withdrawal_id,
          entry_type,
          amount,
          available_balance_after,
          reserved_balance_after,
          reference_key
        )
        VALUES
          ($1, $3, 'DEBIT', $4, $5, $6, $7),
          ($2, $3, 'CREDIT', $4, $8, $9, $10)
      `,
      [
        customer.id,
        ownerWallet.id,
        withdrawal.id,
        amount.toString(),
        customerAvailableAfter.toString(),
        customer.reserved_balance,
        `withdrawal:${withdrawal.id}:customer-debit`,
        ownerWallet.available_balance,
        ownerReservedAfter.toString(),
        `withdrawal:${withdrawal.id}:owner-credit`
      ]
    );

    return withdrawal;
  });
}

export async function getWithdrawal(
  dynamicUserId: string,
  withdrawalId: string
): Promise<ReturnType<typeof mapWithdrawal> | null> {
  const result = await database.query<WithdrawalRow>(
    `
      SELECT withdrawal.*
      FROM idr_withdrawals withdrawal
      JOIN accounts account ON account.id = withdrawal.account_id
      WHERE account.dynamic_user_id = $1 AND withdrawal.id = $2
    `,
    [dynamicUserId, withdrawalId]
  );
  const row = result.rows[0];

  return row ? mapWithdrawal(row) : null;
}

export async function listWithdrawals(
  dynamicUserId: string
): Promise<ReturnType<typeof mapWithdrawal>[]> {
  const result = await database.query<WithdrawalRow>(
    `
      SELECT withdrawal.*
      FROM idr_withdrawals withdrawal
      JOIN accounts account ON account.id = withdrawal.account_id
      WHERE account.dynamic_user_id = $1
      ORDER BY withdrawal.created_at DESC
      LIMIT 50
    `,
    [dynamicUserId]
  );

  return result.rows.map(mapWithdrawal);
}

export async function listPendingWithdrawals(
  dynamicUserId: string,
  origin: TransactionOrigin
): Promise<ReturnType<typeof mapWithdrawal>[]> {
  const result = await database.query<WithdrawalRow>(
    `
      SELECT withdrawal.*
      FROM idr_withdrawals withdrawal
      JOIN accounts account ON account.id = withdrawal.account_id
      WHERE account.dynamic_user_id = $1
        AND withdrawal.origin = $2
        AND withdrawal.status IN ('PENDING', 'PROCESSING')
      ORDER BY withdrawal.created_at ASC
      LIMIT 50
    `,
    [dynamicUserId, origin]
  );

  return result.rows.map(mapWithdrawal);
}

async function claimWithdrawals(
  limit: number,
  withdrawalId?: string
): Promise<WithdrawalRow[]> {
  const requestedFilter = withdrawalId
    ? 'id = $2 AND'
    : '';
  const values = withdrawalId ? [limit, withdrawalId] : [limit];
  const result = await database.query<WithdrawalRow>(
    `
      WITH candidates AS (
        SELECT id
        FROM idr_withdrawals
        WHERE ${requestedFilter}
          (
            (status = 'PENDING' AND next_attempt_at <= NOW())
            OR (status = 'PROCESSING' AND lease_until <= NOW())
          )
        ORDER BY created_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1
      )
      UPDATE idr_withdrawals withdrawal
      SET
        status = 'PROCESSING',
        attempts = attempts + 1,
        lease_until = NOW() + INTERVAL '60 seconds',
        updated_at = NOW()
      FROM candidates
      WHERE withdrawal.id = candidates.id
      RETURNING withdrawal.*
    `,
    values
  );

  return result.rows;
}

async function setRetry(
  withdrawal: WithdrawalRow,
  errorCode: string
): Promise<void> {
  const delayMs = Math.min(
    5_000 * 2 ** Math.min(withdrawal.attempts, 6),
    300_000
  );

  await database.query(
    `
      UPDATE idr_withdrawals
      SET
        status = 'PENDING',
        next_attempt_at = $2,
        lease_until = NULL,
        last_error = $3,
        updated_at = NOW()
      WHERE id = $1 AND status = 'PROCESSING'
    `,
    [
      withdrawal.id,
      new Date(Date.now() + delayMs),
      errorCode
    ]
  );
}

async function lockSettlementWallets(
  client: PoolClient,
  withdrawal: WithdrawalRow
): Promise<{ customer: WalletRow; owner: WalletRow }> {
  return lockWalletPair(
    client,
    withdrawal.account_id,
    withdrawal.owner_account_id
  );
}

async function debitOwnerReservation(withdrawalId: string): Promise<void> {
  await inTransaction(async (client) => {
    const withdrawal = await lockWithdrawal(client, withdrawalId);

    if (
      !withdrawal ||
      withdrawal.status !== 'PROCESSING' ||
      withdrawal.owner_debited_at
    ) {
      return;
    }

    const { owner } = await lockSettlementWallets(client, withdrawal);
    const amount = BigInt(withdrawal.amount);
    const ownerReserved = BigInt(owner.reserved_balance);

    if (ownerReserved < amount) {
      throw new Error('Indorax owner withdrawal reservation is inconsistent');
    }

    const ownerReservedAfter = ownerReserved - amount;

    await client.query(
      `
        UPDATE idr_wallets
        SET reserved_balance = $2, updated_at = NOW()
        WHERE id = $1
      `,
      [owner.id, ownerReservedAfter.toString()]
    );
    await client.query(
      `
        INSERT INTO idr_ledger_entries (
          wallet_id,
          withdrawal_id,
          entry_type,
          amount,
          available_balance_after,
          reserved_balance_after,
          reference_key
        )
        VALUES ($1, $2, 'DEBIT', $3, $4, $5, $6)
      `,
      [
        owner.id,
        withdrawal.id,
        amount.toString(),
        owner.available_balance,
        ownerReservedAfter.toString(),
        `withdrawal:${withdrawal.id}:owner-debit`
      ]
    );
    await client.query(
      `
        UPDATE idr_withdrawals
        SET owner_debited_at = NOW(), updated_at = NOW()
        WHERE id = $1
      `,
      [withdrawal.id]
    );
  });
}

async function completeWithdrawal(withdrawalId: string): Promise<void> {
  await inTransaction(async (client) => {
    const withdrawal = await lockWithdrawal(client, withdrawalId);

    if (!withdrawal || withdrawal.status !== 'PROCESSING') {
      return;
    }

    if (!withdrawal.owner_debited_at) {
      throw new Error(
        'Indorax owner withdrawal was not debited before settlement'
      );
    }

    await client.query(
      `
        UPDATE idr_withdrawals
        SET
          status = 'COMPLETED',
          lease_until = NULL,
          last_error = NULL,
          failure_reason = NULL,
          completed_at = NOW(),
          updated_at = NOW()
        WHERE id = $1
      `,
      [withdrawal.id]
    );
  });
}

async function failWithdrawal(
  withdrawalId: string,
  failureReason: string
): Promise<void> {
  await inTransaction(async (client) => {
    const withdrawal = await lockWithdrawal(client, withdrawalId);

    if (!withdrawal || withdrawal.status !== 'PROCESSING') {
      return;
    }

    if (!withdrawal.owner_debited_at) {
      throw new Error(
        'Indorax owner withdrawal was not debited before settlement'
      );
    }

    const { customer } = await lockSettlementWallets(client, withdrawal);
    const amount = BigInt(withdrawal.amount);
    const customerAvailable = BigInt(customer.available_balance);

    if (customerAvailable + amount > maxPostgresBigint) {
      throw new Error('Indorax customer refund exceeds the supported balance');
    }

    const customerAvailableAfter = customerAvailable + amount;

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
          withdrawal_id,
          entry_type,
          amount,
          available_balance_after,
          reserved_balance_after,
          reference_key
        )
        VALUES ($1, $2, 'CREDIT', $3, $4, $5, $6)
      `,
      [
        customer.id,
        withdrawal.id,
        amount.toString(),
        customerAvailableAfter.toString(),
        customer.reserved_balance,
        `withdrawal:${withdrawal.id}:customer-refund`
      ]
    );
    await client.query(
      `
        UPDATE idr_withdrawals
        SET
          status = 'FAILED',
          lease_until = NULL,
          last_error = NULL,
          failure_reason = $2,
          updated_at = NOW()
        WHERE id = $1
      `,
      [withdrawal.id, failureReason]
    );
  });
}

async function processClaimedWithdrawal(
  withdrawal: WithdrawalRow
): Promise<void> {
  await debitOwnerReservation(withdrawal.id);

  try {
    await sendXopayWithdrawal({
      withdrawalId: withdrawal.id,
      email: withdrawal.customer_email,
      amount: withdrawal.amount
    }, withdrawal.origin);
  } catch (error) {
    if (error instanceof XopayWithdrawalError) {
      if (error.retryable) {
        await setRetry(withdrawal, error.code);
      } else {
        await failWithdrawal(withdrawal.id, error.code);
      }
      return;
    }

    console.error(
      '[indoraxx-api] unexpected XoPay withdrawal processing error',
      error
    );
    await setRetry(withdrawal, 'WITHDRAWAL_PROCESSOR_ERROR');
    return;
  }

  await completeWithdrawal(withdrawal.id);
}

export async function processWithdrawalById(
  withdrawalId: string
): Promise<void> {
  const [withdrawal] = await claimWithdrawals(1, withdrawalId);

  if (withdrawal) {
    await processClaimedWithdrawal(withdrawal);
  }
}

let processorTimer: NodeJS.Timeout | null = null;
let processorRunning = false;

async function processPendingWithdrawals(): Promise<void> {
  if (
    processorRunning ||
    (!getXopayWithdrawalConfig('INDORAX') &&
      !getXopayWithdrawalConfig('CRYPTOPAY'))
  ) {
    return;
  }

  processorRunning = true;

  try {
    const withdrawals = await claimWithdrawals(10);

    for (const withdrawal of withdrawals) {
      try {
        await processClaimedWithdrawal(withdrawal);
      } catch (error) {
        console.error(
          '[indoraxx-api] withdrawal settlement failed',
          error
        );
      }
    }
  } finally {
    processorRunning = false;
  }
}

export function startWithdrawalProcessor(): void {
  if (processorTimer) {
    return;
  }

  processorTimer = setInterval(() => {
    void processPendingWithdrawals().catch((error: unknown) => {
      console.error(
        '[indoraxx-api] withdrawal processor cycle failed',
        error
      );
    });
  }, 5_000);
  processorTimer.unref();
  void processPendingWithdrawals().catch((error: unknown) => {
    console.error(
      '[indoraxx-api] initial withdrawal processing failed',
      error
    );
  });
}

export function stopWithdrawalProcessor(): void {
  if (processorTimer) {
    clearInterval(processorTimer);
    processorTimer = null;
  }
}
