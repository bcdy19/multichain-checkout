import { readConfig } from './config.js';
import { createEvmIndexer } from './chains/evm/indexer.js';
import { createJsonRpcClient } from './chains/rpc.js';
import { runWorker, type Worker } from './chains/runner.js';
import { createSolanaWatcher } from './chains/solana/watcher.js';
import { createPool, migrate } from './db/pool.js';
import { createOrderService } from './domain/orders.js';
import { createMerchantAuth } from './http/auth.js';
import { buildApp } from './http/app.js';
import { createWebhookDispatcher } from './webhooks/dispatcher.js';

const config = readConfig();
const db = createPool(config.databaseUrl);
const applied = await migrate(db);
if (applied.length) console.info(`Applied migrations: ${applied.join(', ')}`);

const webhooksEnabled = Boolean(config.webhook);
const workers: { worker: Worker; intervalMs: number }[] = [];

for (const network of config.evm.filter((candidate) => candidate.enabled)) {
  workers.push({
    worker: createEvmIndexer({ db, network, rpc: createJsonRpcClient(network.rpcUrl), webhooksEnabled }),
    intervalMs: config.pollIntervalMs,
  });
}
if (config.solana.enabled) {
  workers.push({
    worker: createSolanaWatcher({ db, network: config.solana, rpc: createJsonRpcClient(config.solana.rpcUrl), webhooksEnabled }),
    // Public devnet RPC is rate limited and each open order costs a lookup, so poll it a little less often.
    intervalMs: Math.max(config.pollIntervalMs, 5_000),
  });
}
if (config.webhook) {
  workers.push({ worker: createWebhookDispatcher({ db, ...config.webhook }), intervalMs: 1_000 });
}

const orders = createOrderService(db);
const auth = createMerchantAuth({ password: config.merchantPassword, apiKey: config.merchantApiKey, secureCookies: config.secureCookies });
const solanaRpc = createJsonRpcClient(config.solana.rpcUrl);
const app = await buildApp({ db, config, orders, auth, solanaRpc });

const controller = new AbortController();
const running = workers.map(({ worker, intervalMs }) => runWorker(worker, { intervalMs, signal: controller.signal }));

await app.listen({ host: config.host, port: config.port });
console.info(`Checkout listening at http://${config.host}:${config.port}`);
console.info(`Workers: ${workers.map(({ worker }) => worker.id).join(', ') || 'none (configure a network in .env)'}`);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  controller.abort();
  await app.close();
  await Promise.allSettled(running);
  await db.end();
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
