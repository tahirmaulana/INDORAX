import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.js';

const env: NodeJS.ProcessEnv = {
  XOPAY_API_BASE_URL: 'https://xopay.example/api',
  INDORAX_API_BASE_URL: 'https://indorax.example',
  SMARTDOOIT_INTERNAL_API_KEY: 'a'.repeat(64),
  SMARTDOOIT_SESSION_ENCRYPTION_KEY: 'b'.repeat(64),
  SMARTDOOIT_CORS_ORIGINS: 'https://indorax-tahir.up.railway.app'
};

test('Worker serves the API health check using its environment bindings', async () => {
  const response = await worker.fetch(
    new Request('https://smartdooit.maulanataheer.workers.dev/api/health', {
      headers: { Origin: 'https://indorax-tahir.up.railway.app' }
    }),
    env
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: 'ok',
    service: 'smartdooit-api'
  });
  assert.equal(
    response.headers.get('Access-Control-Allow-Origin'),
    'https://indorax-tahir.up.railway.app'
  );
});
