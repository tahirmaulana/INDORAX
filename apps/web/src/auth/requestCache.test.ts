import assert from 'node:assert/strict';
import test from 'node:test';
import { createTtlLoader, dedupeInFlight } from './requestCache.js';

test('dedupeInFlight shares concurrent calls and clears on settle', async () => {
  const cache = new Map<string, Promise<number>>();
  let calls = 0;

  const [a, b] = await Promise.all([
    dedupeInFlight(cache, 'k', async () => {
      calls += 1;
      await Promise.resolve();
      return calls;
    }),
    dedupeInFlight(cache, 'k', async () => {
      calls += 1;
      return calls;
    })
  ]);

  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(calls, 1);
  assert.equal(cache.size, 0);

  const c = await dedupeInFlight(cache, 'k', async () => {
    calls += 1;
    return calls;
  });
  assert.equal(c, 2);
});

test('dedupeInFlight does not retain rejected promises', async () => {
  const cache = new Map<string, Promise<number>>();
  let calls = 0;

  await assert.rejects(() =>
    dedupeInFlight(cache, 'k', async () => {
      calls += 1;
      throw new Error('boom');
    })
  );

  assert.equal(cache.size, 0);
  const next = await dedupeInFlight(cache, 'k', async () => {
    calls += 1;
    return 42;
  });
  assert.equal(next, 42);
  assert.equal(calls, 2);
});

test('createTtlLoader caches resolved values until TTL expires and skips errors', async () => {
  let time = 1000;
  let calls = 0;
  let shouldFail = true;

  const load = createTtlLoader(
    15_000,
    async () => {
      calls += 1;
      if (shouldFail) {
        throw new Error('transient');
      }
      return { rate: calls };
    },
    () => time
  );

  await assert.rejects(() => load());
  shouldFail = false;

  const [first, second] = await Promise.all([load(), load()]);
  assert.equal(first.rate, 2);
  assert.equal(second.rate, 2);
  assert.equal(calls, 2);

  time += 10_000;
  const cached = await load();
  assert.equal(cached.rate, 2);
  assert.equal(calls, 2);

  time += 6_000;
  const refreshed = await load();
  assert.equal(refreshed.rate, 3);
  assert.equal(calls, 3);
});

test('createTtlLoader force parameter bypasses cached TTL value and forwards force flag', async () => {
  let time = 1000;
  let calls = 0;
  const seenForce: boolean[] = [];

  const load = createTtlLoader(
    15_000,
    async (force = false) => {
      calls += 1;
      seenForce.push(force);
      return { calls, force };
    },
    () => time
  );

  assert.deepEqual(await load(), { calls: 1, force: false });
  assert.deepEqual(await load(), { calls: 1, force: false });
  assert.deepEqual(await load(true), { calls: 2, force: true });
  assert.deepEqual(await load(), { calls: 2, force: true });
  assert.deepEqual(seenForce, [false, true]);
});
