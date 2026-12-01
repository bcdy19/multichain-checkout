import pg from 'pg';
import { Wallet } from 'ethers';
import { readEvmNetworks, type EvmNetworkConfig } from '../../src/config.js';
import { createEvmIndexer } from '../../src/chains/evm/indexer.js';
import { evmReference } from '../../src/chains/evm/router.js';
import { createJsonRpcClient } from '../../src/chains/rpc.js';
import { createPool, migrate, type Db } from '../../src/db/pool.js';
import { createOrderService } from '../../src/domain/orders.js';
import { anvil } from '../../scripts/lib/anvil.js';
import { deployMockUsdc, deployRouter } from '../../scripts/lib/contracts.js';

const ADMIN_URL = process.env.DATABASE_URL ?? 'postgresql://checkout:checkout@127.0.0.1:54329/checkout';
const RPC_URL = process.env.LOCAL_RPC_URL ?? 'http://127.0.0.1:8545';
export const FINALITY_DEPTH = 3;

/** A dedicated, freshly migrated database so tests never touch development data. */
export async function freshDatabase(): Promise<Db> {
  const url = new URL(ADMIN_URL);
  const name = `${url.pathname.slice(1)}_test`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rowCount) await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();

  url.pathname = `/${name}`;
  const db = createPool(url.toString());
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  return db;
}

/** Deploys a fresh MockUSDC + router on the shared Anvil chain and wires an indexer to them. */
export async function localChain(db: Db, { webhooksEnabled = false } = {}) {
  const chain = anvil(RPC_URL);
  const usdc = await deployMockUsdc(chain.deployer);
  const router = await deployRouter(chain.deployer, usdc.address, chain.merchant.address);

  const network: EvmNetworkConfig = {
    ...readEvmNetworks({
      EVM_MERCHANT_ADDRESS: chain.merchant.address,
      LOCAL_RPC_URL: RPC_URL,
      LOCAL_TOKEN_ADDRESS: usdc.address,
      LOCAL_ROUTER_ADDRESS: router.address,
      LOCAL_ROUTER_BLOCK: String(router.blockNumber),
      LOCAL_FINALITY: String(FINALITY_DEPTH),
    }).find((candidate) => candidate.id === 'local')!,
  };
  const indexer = createEvmIndexer({ db, network, rpc: createJsonRpcClient(RPC_URL), webhooksEnabled });

  const token = chain.usdc(usdc.address, chain.deployer as never);
  await (await token.getFunction('mint')(chain.payer.address, 1_000_000_000n)).wait();
  await (await chain.usdc(usdc.address, chain.payer as never).getFunction('approve')(router.address, 2n ** 255n)).wait();

  const payer = chain.router(router.address, chain.payer as never);

  /** Signs a payment without sending it, so the exact same transaction can be re-broadcast after a reorg. */
  async function signPayment(orderId: string, amountAtomic: bigint, wallet: Wallet = chain.payer) {
    const request = await chain.router(router.address).getFunction('pay').populateTransaction(evmReference(orderId), amountAtomic);
    const populated = await wallet.populateTransaction({ ...request, from: wallet.address });
    return wallet.signTransaction(populated);
  }

  async function broadcast(raw: string) {
    const response = await chain.provider.broadcastTransaction(raw);
    const receipt = await response.wait();
    return receipt!;
  }

  async function pay(orderId: string, amountAtomic: bigint) {
    const receipt = await (await payer.getFunction('pay')(evmReference(orderId), amountAtomic)).wait();
    return receipt!;
  }

  /** Ticks until the indexer reports it is caught up with the head. */
  async function sync() {
    const results = [];
    for (let i = 0; i < 50; i++) {
      const result = await indexer.tick();
      results.push(result);
      if (result.caughtUp) return results;
    }
    throw new Error('Indexer did not catch up.');
  }

  return { chain, network, indexer, usdc, router, pay, signPayment, broadcast, sync };
}

export async function outboxTypes(db: Db, orderId: string) {
  return (await db.query<{ type: string }>('SELECT type FROM outbox_events WHERE order_id = $1 ORDER BY created_at, id', [orderId]))
    .rows.map((row) => row.type);
}

export async function paymentEventKinds(db: Db, orderId: string) {
  return (await db.query<{ kind: string }>(
    `SELECT e.kind FROM payment_events e JOIN payments p ON p.id = e.payment_id WHERE p.order_id = $1 ORDER BY e.id`,
    [orderId],
  )).rows.map((row) => row.kind);
}

export { createOrderService };
