/**
 * Narrated reorg demo against a running server (`npm run dev` with the local network configured).
 *
 *  1. Create an order and pay it on Anvil              → order is "confirming"
 *  2. Replace the payment's block with a different one → payment "reorged out", order back to "pending"
 *  3. Re-broadcast the same signed transaction         → same payment "re-included" in a later block
 *  4. Mine past the finality depth                     → order "paid", exactly once
 */
import { evmReference } from '../src/chains/evm/router.js';
import { anvil } from './lib/anvil.js';

const baseUrl = process.env.DEMO_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3000}`;
const apiKey = process.env.MERCHANT_API_KEY;
const routerAddress = process.env.LOCAL_ROUTER_ADDRESS;
const depth = Number(process.env.LOCAL_FINALITY ?? 3);
if (!routerAddress) throw new Error('Run `npm run local:setup` first.');

const chain = anvil(process.env.LOCAL_RPC_URL);
const headers = { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };

interface Order {
  id: string;
  status: string;
  payments: { id: string; state: string; disposition: string | null; blockNumber: number; events: { kind: string; blockNumber: number | null }[] }[];
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
  return response.json() as Promise<T>;
}

async function waitFor(orderId: string, label: string, predicate: (order: Order) => boolean): Promise<Order> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const order = await api<Order>(`/api/orders/${orderId}`);
    if (predicate(order)) return order;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out waiting for: ${label}. Is the server running with the local network enabled?`);
}

const step = (n: number, text: string) => console.log(`\n\x1b[1m${n}. ${text}\x1b[0m`);
const show = (order: Order) => {
  const payment = order.payments[0];
  console.log(`   order: ${order.status.padEnd(10)} payment: ${payment ? `${payment.state} @ block ${payment.blockNumber}` : '-'}`);
};

const order = await api<Order>('/api/orders', { method: 'POST', body: JSON.stringify({ amount: '10', title: 'Reorg demo' }) });
console.log(`Order ${order.id} — 10 USDC`);
console.log(`Merchant console: ${baseUrl}/orders/${order.id}`);

const request = await chain.router(routerAddress).getFunction('pay').populateTransaction(evmReference(order.id), 10_000_000n);
const raw = await chain.payer.signTransaction(await chain.payer.populateTransaction({ ...request, from: chain.payer.address }));

step(1, 'Pay the order');
const snapshot = await chain.snapshot();
const first = await (await chain.provider.broadcastTransaction(raw)).wait();
console.log(`   tx ${first!.hash} mined in block ${first!.blockNumber}`);
show(await waitFor(order.id, 'payment observed', (o) => o.status === 'confirming'));

step(2, `Reorg: replace block ${first!.blockNumber} with a block that does not contain the payment`);
await chain.revert(snapshot);
await chain.mine(1);
show(await waitFor(order.id, 'payment reorged out', (o) => o.payments[0]?.state === 'orphaned'));

step(3, 'The same signed transaction is included again in a later block');
const second = await (await chain.provider.broadcastTransaction(raw)).wait();
console.log(`   same tx ${second!.hash === first!.hash ? 'hash' : 'HASH CHANGED?'} — now in block ${second!.blockNumber}`);
show(await waitFor(order.id, 'payment re-included', (o) => o.payments[0]?.state === 'observed'));

step(4, `Mine ${depth} more blocks so the payment's block is final`);
await chain.mine(depth);
const paid = await waitFor(order.id, 'order paid', (o) => o.status === 'paid');
show(paid);

console.log('\nPayment history:');
for (const event of paid.payments[0]!.events) console.log(`   ${event.kind.padEnd(12)} block ${event.blockNumber ?? '-'}`);
console.log(`\nPayments recorded for this order: ${paid.payments.length}  (one transaction, counted once)`);
