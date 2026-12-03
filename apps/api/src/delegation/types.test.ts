import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseDynamicDelegationWebhook
} from './types.js';

test(
  'accepts delegation webhooks with userId in data',
  () => {
    const userId =
      '33d6c82e-e3c7-4b77-9340-2014e0dad81a';
    const event =
      parseDynamicDelegationWebhook({
        environmentId: 'environment',
        environmentName: 'Sandbox',
        eventId: 'event',
        eventName: 'wallet.delegation.revoked',
        messageId: 'message',
        timestamp: '2026-12-03T00:00:00.000Z',
        webhookId: 'webhook',
        userId: null,
        data: {
          chain: 'EVM',
          publicKey:
            '0xCb231d3b113472Eb42cb8D3A744629A4BdC4d540',
          userId,
          walletId: 'wallet'
        }
      });

    assert.equal(event.userId, userId);
    assert.equal(event.data.userId, userId);
  }
);
