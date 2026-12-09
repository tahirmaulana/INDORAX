import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { readConfig } from './config.js';

const config = readConfig();
const app = createApp(config);

serve({
  fetch: app.fetch,
  port: config.port,
  hostname: config.host
});

console.log(
  `[smartdooit-api] listening on ${config.host}:${config.port}`
);
