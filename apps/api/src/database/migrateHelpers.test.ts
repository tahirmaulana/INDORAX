import assert from 'node:assert/strict';
import test from 'node:test';
import {
  planMigrations,
  selectMigrationFilenames,
  stripTransactionWrapper
} from './migrateHelpers.js';

test('selectMigrationFilenames filters non-migrations and sorts ascending', () => {
  const entries = [
    '003_conversion_tax.sql',
    '004_idr_withdrawals.sql',
    '005_withdrawal_owner_debit_stage.sql',
    '006_idr_deposits.sql',
    'README.md',
    'schema.sql',
    '001_conversions.sql',
    '002_pending_sell_amounts.sql',
    '.DS_Store'
  ];

  assert.deepEqual(selectMigrationFilenames(entries), [
    '001_conversions.sql',
    '002_pending_sell_amounts.sql',
    '003_conversion_tax.sql',
    '004_idr_withdrawals.sql',
    '005_withdrawal_owner_debit_stage.sql',
    '006_idr_deposits.sql'
  ]);
});

test('stripTransactionWrapper removes outer BEGIN and COMMIT while preserving SQL', () => {
  const wrapped = `
    BEGIN;
    ALTER TABLE conversions ADD COLUMN foo text;
    COMMIT;
  `;
  assert.equal(
    stripTransactionWrapper(wrapped),
    'ALTER TABLE conversions ADD COLUMN foo text;'
  );

  const lowercase = 'begin; CREATE INDEX idx ON conversions(id); commit;';
  assert.equal(
    stripTransactionWrapper(lowercase),
    'CREATE INDEX idx ON conversions(id);'
  );

  const plain = 'ALTER TABLE conversions ADD COLUMN bar integer;';
  assert.equal(stripTransactionWrapper(plain), plain);

  assert.throws(() => stripTransactionWrapper('BEGIN;\nCOMMIT;'));
  assert.throws(() => stripTransactionWrapper('   '));
});

test('planMigrations skips recorded, baselines legacy present, and applies pending', () => {
  const filenames = [
    '001_conversions.sql',
    '002_pending_sell_amounts.sql',
    '003_conversion_tax.sql',
    '004_idr_withdrawals.sql',
    '005_withdrawal_owner_debit_stage.sql',
    '006_idr_deposits.sql'
  ];
  const recorded = new Set(['001_conversions.sql']);
  const alreadyPresent = new Set(['002_pending_sell_amounts.sql']);

  assert.deepEqual(planMigrations(filenames, recorded, alreadyPresent), [
    { filename: '001_conversions.sql', action: 'skip' },
    { filename: '002_pending_sell_amounts.sql', action: 'baseline' },
    { filename: '003_conversion_tax.sql', action: 'apply' },
    { filename: '004_idr_withdrawals.sql', action: 'apply' },
    { filename: '005_withdrawal_owner_debit_stage.sql', action: 'apply' },
    { filename: '006_idr_deposits.sql', action: 'apply' }
  ]);
});
