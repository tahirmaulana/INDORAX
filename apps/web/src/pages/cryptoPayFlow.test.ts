import assert from 'node:assert/strict';
import test from 'node:test';
import { signAndReportCryptoLock } from './cryptoPayFlow.js';

test('Dynamic signing rejection fails Crypto Pay without reporting a lock', async () => {
  let reported = false;
  const failures: string[] = [];

  await assert.rejects(
    signAndReportCryptoLock(
      async () => {
        throw Object.assign(new Error('User rejected the request'), {
          code: 4001
        });
      },
      async () => {
        reported = true;
      },
      async (reason) => {
        failures.push(reason);
      }
    ),
    /User rejected/
  );

  assert.equal(reported, false);
  assert.deepEqual(failures, ['WALLET_REJECTED']);
});

test('a reverted lock is failed with its transaction hash', async () => {
  const failures: Array<[string, string | undefined]> = [];
  await assert.rejects(
    signAndReportCryptoLock(
      async () => {
        throw Object.assign(new Error('Lock reverted'), {
          transactionHash: `0x${'a'.repeat(64)}`,
          reverted: true
        });
      },
      async () => undefined,
      async (reason, hash) => {
        failures.push([reason, hash]);
      }
    ),
    /Lock reverted/
  );
  assert.deepEqual(failures, [
    ['USDC_LOCK_REVERTED', `0x${'a'.repeat(64)}`]
  ]);
});

test('reporting failures do not falsely mark an already submitted lock failed', async () => {
  const failures: string[] = [];
  await assert.rejects(
    signAndReportCryptoLock(
      async () => `0x${'b'.repeat(64)}`,
      async () => {
        throw new Error('API unavailable');
      },
      async (reason) => {
        failures.push(reason);
      }
    ),
    /API unavailable/
  );
  assert.deepEqual(failures, []);
});

test('an ambiguous wallet/RPC error remains pending instead of enabling payout', async () => {
  const failures: string[] = [];
  let reported = false;
  await assert.rejects(
    signAndReportCryptoLock(
      async () => {
        throw new Error('RPC timed out after wallet submission');
      },
      async () => {
        reported = true;
      },
      async (reason) => {
        failures.push(reason);
      }
    ),
    /RPC timed out/
  );
  assert.equal(reported, false);
  assert.deepEqual(failures, []);
});
