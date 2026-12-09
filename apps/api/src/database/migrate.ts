import { readdir, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { database } from './client.js';
import {
  planMigrations,
  selectMigrationFilenames,
  stripTransactionWrapper,
  type MigrationPlanItem
} from './migrateHelpers.js';

const ADVISORY_LOCK_KEY = 'indorax_schema_migrations';

interface LegacyCheck {
  filename: string;
  sql: string;
}

const LEGACY_PRESENCE_CHECKS: LegacyCheck[] = [
  {
    filename: '001_conversions.sql',
    sql: "SELECT to_regclass('public.conversions') IS NOT NULL AS present"
  },
  {
    filename: '002_pending_sell_amounts.sql',
    sql: `
      SELECT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = to_regclass('public.conversions')
          AND conname = 'conversions_completed_amounts_check'
      ) AS present
    `
  },
  {
    filename: '003_conversion_tax.sql',
    sql: `
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'conversions'
          AND column_name = 'tax_amount_idr'
      ) AS present
    `
  },
  {
    filename: '004_idr_withdrawals.sql',
    sql: "SELECT to_regclass('public.idr_withdrawals') IS NOT NULL AS present"
  },
  {
    filename: '005_withdrawal_owner_debit_stage.sql',
    sql: `
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'idr_withdrawals'
          AND column_name = 'owner_debited_at'
      ) AS present
    `
  },
  {
    filename: '006_idr_deposits.sql',
    sql: `
      SELECT
        to_regclass('public.idr_deposits') IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'idr_ledger_entries'
            AND column_name = 'deposit_id'
        ) AS present
    `
  }
];

function parseCliArgs(args: string[]): { dryRun: boolean } {
  let dryRun = false;

  for (const arg of args) {
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--') {
      continue;
    } else {
      throw new Error(
        `Unknown option "${arg}". Usage: pnpm run db:migrate [-- --dry-run]`
      );
    }
  }

  return { dryRun };
}

async function readRecordedMigrations(
  client: PoolClient
): Promise<Set<string>> {
  const tableCheck = await client.query<{ table_name: string | null }>(
    "SELECT to_regclass('public.schema_migrations') AS table_name"
  );

  if (!tableCheck.rows[0]?.table_name) {
    return new Set();
  }

  const rows = await client.query<{ filename: string }>(
    'SELECT filename FROM schema_migrations'
  );

  return new Set(rows.rows.map((row) => row.filename));
}

async function detectAlreadyPresentMigrations(
  client: PoolClient,
  filenames: string[],
  recorded: ReadonlySet<string>
): Promise<Set<string>> {
  const present = new Set<string>();
  const checksByName = new Map(
    LEGACY_PRESENCE_CHECKS.map((check) => [check.filename, check.sql])
  );

  for (const filename of filenames) {
    if (recorded.has(filename)) {
      continue;
    }

    const checkSql = checksByName.get(filename);
    if (!checkSql) {
      continue;
    }

    const result = await client.query<{ present: boolean }>(checkSql);
    if (result.rows[0]?.present) {
      present.add(filename);
    }
  }

  return present;
}

function logDryRunPlan(plan: MigrationPlanItem[]): void {
  const pending = plan.filter((item) => item.action !== 'skip');

  if (pending.length === 0) {
    console.log('[migrate] dry-run: database is already up to date');
    return;
  }

  for (const item of pending) {
    console.log(`[migrate] dry-run ${item.action}: ${item.filename}`);
  }
}

async function applyMigrationFile(
  client: PoolClient,
  migrationsDirUrl: URL,
  filename: string
): Promise<void> {
  const rawSql = await readFile(new URL(filename, migrationsDirUrl), 'utf8');
  const sql = stripTransactionWrapper(rawSql);

  await client.query('BEGIN');
  try {
    await client.query(sql);
    await client.query(
      'INSERT INTO schema_migrations (filename) VALUES ($1)',
      [filename]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main(): Promise<void> {
  let dryRun = false;

  try {
    ({ dryRun } = parseCliArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'Invalid arguments'
    );
    process.exitCode = 1;
    return;
  }

  const migrationsDirUrl = new URL('./migrations/', import.meta.url);
  const entries = await readdir(migrationsDirUrl);
  const filenames = selectMigrationFilenames(entries);

  const client = await database.connect();
  let lockAcquired = false;

  try {
    if (dryRun) {
      const recorded = await readRecordedMigrations(client);
      const alreadyPresent = await detectAlreadyPresentMigrations(
        client,
        filenames,
        recorded
      );
      const plan = planMigrations(filenames, recorded, alreadyPresent);
      logDryRunPlan(plan);
      return;
    }

    await client.query('SELECT pg_advisory_lock(hashtext($1))', [
      ADVISORY_LOCK_KEY
    ]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamp with time zone NOT NULL DEFAULT now()
      )
    `);

    const recorded = await readRecordedMigrations(client);
    const alreadyPresent = await detectAlreadyPresentMigrations(
      client,
      filenames,
      recorded
    );
    const plan = planMigrations(filenames, recorded, alreadyPresent);

    let appliedCount = 0;
    let baselinedCount = 0;

    for (const item of plan) {
      if (item.action === 'skip') {
        continue;
      }

      if (item.action === 'baseline') {
        await client.query(
          'INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING',
          [item.filename]
        );
        baselinedCount += 1;
        console.log(`[migrate] baselined (already applied): ${item.filename}`);
        continue;
      }

      await applyMigrationFile(client, migrationsDirUrl, item.filename);
      appliedCount += 1;
      console.log(`[migrate] applied: ${item.filename}`);
    }

    if (appliedCount === 0 && baselinedCount === 0) {
      console.log(
        `[migrate] already up to date (${recorded.size} recorded)`
      );
    }
  } finally {
    if (lockAcquired) {
      await client
        .query('SELECT pg_advisory_unlock(hashtext($1))', [ADVISORY_LOCK_KEY])
        .catch(() => undefined);
    }
    client.release();
    await database.end();
  }
}

await main();
