import { Contract, Signature, Wallet } from 'ethers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/pool.js';
import type { OrderService } from '../../src/domain/orders.js';
import { createOrderService, FINALITY_DEPTH, freshDatabase, localChain, outboxTypes, paymentEventKinds } from './harness.js';

const TEN_USDC = 10_000_000n;

let db: Db;
let orders: OrderService;
let local: Awaited<ReturnType<typeof localChain>>;

beforeAll(async () => {
  db = await freshDatabase();
  orders = createOrderService(db);
  local = await localChain(db, { webhooksEnabled: true });
  await local.sync();
});

afterAll(async () => {
  await db?.end();
});

const newOrder = async (amount = '10') => (await orders.createOrder({ amount })).order;
const status = async (id: string) => (await orders.getOrder(id))!;

describe('EVM indexer', () => {
  it('pays only the order whose reference is on the payment, and only after finality', async () => {
    const a = await newOrder();
    const b = await newOrder();
    await local.pay(b.id, TEN_USDC);

    await local.sync();
    expect((await status(a.id)).status).toBe('pending');
    expect((await status(b.id)).status).toBe('confirming');

    await local.chain.mine(FINALITY_DEPTH);
    await local.sync();
    const paid = await status(b.id);
    expect(paid.status).toBe('paid');
    expect(paid.payments).toHaveLength(1);
    expect(paid.payments[0]).toMatchObject({ state: 'finalized', disposition: 'accepted', amount: '10' });
    expect(await outboxTypes(db, b.id)).toEqual(['order.payment_detected', 'order.paid']);
  });

  it('catches up on payments made while it was stopped, and re-reading a range never double counts', async () => {
    const batch = [await newOrder(), await newOrder(), await newOrder()];
    for (const order of batch) await local.pay(order.id, TEN_USDC);
    await local.chain.mine(FINALITY_DEPTH);

    await local.sync();
    for (const order of batch) {
      expect((await status(order.id)).status).toBe('paid');
      // Already final when first seen, so the merchant gets a single "paid" event with no "detected" step.
      expect(await outboxTypes(db, order.id)).toEqual(['order.paid']);
    }

    // Simulate a crash that lost the cursor: rewind it to before the router existed and index everything again.
    await db.query(`UPDATE chain_cursors SET block_number = $1, block_hash = NULL WHERE network = 'local'`, [local.router.blockNumber - 1]);
    await local.sync();

    for (const order of batch) {
      const view = await status(order.id);
      expect(view.payments).toHaveLength(1);
      expect(await outboxTypes(db, order.id)).toEqual(['order.paid']);
    }
  });

  it('reverts a payment whose block is replaced, then counts it once when the same transaction is re-included', async () => {
    const order = await newOrder();
    const raw = await local.signPayment(order.id, TEN_USDC);
    const snapshot = await local.chain.snapshot();

    const original = await local.broadcast(raw);
    await local.sync();
    const observed = await status(order.id);
    expect(observed.status).toBe('confirming');
    const paymentId = observed.payments[0]!.id;

    // Reorg: drop the block with the payment and build a different block at the same height.
    await local.chain.revert(snapshot);
    await local.chain.mine(1);
    const results = await local.sync();
    expect(results.some((result) => result.reorg)).toBe(true);

    const reverted = await status(order.id);
    expect(reverted.status).toBe('pending');
    expect(reverted.payments[0]).toMatchObject({ id: paymentId, state: 'orphaned', disposition: null });

    // The same signed transaction lands in a later block.
    const reincluded = await local.broadcast(raw);
    expect(reincluded.hash).toBe(original.hash);
    expect(reincluded.blockNumber).toBeGreaterThan(original.blockNumber);
    await local.sync();
    await local.chain.mine(FINALITY_DEPTH);
    await local.sync();

    const final = await status(order.id);
    expect(final.status).toBe('paid');
    expect(final.payments).toHaveLength(1);
    expect(final.payments[0]).toMatchObject({ id: paymentId, state: 'finalized', blockNumber: reincluded.blockNumber });
    expect(await paymentEventKinds(db, order.id)).toEqual(['observed', 'reorged-out', 'reincluded', 'finalized']);
    expect(await outboxTypes(db, order.id)).toEqual([
      'order.payment_detected', 'order.payment_reverted', 'order.payment_detected', 'order.paid',
    ]);
  });

  it('detects a reorg that happened while the indexer was not running', async () => {
    const order = await newOrder();
    const snapshot = await local.chain.snapshot();
    await local.pay(order.id, TEN_USDC);
    await local.sync();
    expect((await status(order.id)).status).toBe('confirming');

    // Indexer "down": the chain reorganises to a longer branch without the payment.
    await local.chain.revert(snapshot);
    await local.chain.mine(2);
    const results = await local.sync();

    expect(results.find((result) => result.reorg)?.reorg).toMatchObject({ orphanedOrders: 1 });
    expect((await status(order.id)).status).toBe('pending');
    const cursor = (await db.query(`SELECT reorg_count, last_reorg_depth FROM chain_cursors WHERE network = 'local'`)).rows[0];
    expect(cursor.reorg_count).toBeGreaterThanOrEqual(2);
  });

  it('keeps one accepted payment per order and flags the rest for review once final', async () => {
    const order = await newOrder();
    await local.pay(order.id, TEN_USDC);
    await local.pay(order.id, TEN_USDC);
    await local.pay(order.id, 5_000_000n);
    await local.chain.mine(FINALITY_DEPTH);
    await local.sync();

    const view = await status(order.id);
    expect(view.status).toBe('paid');
    expect(view.payments.map((payment) => payment.disposition)).toEqual(['accepted', 'duplicate', 'wrong-amount']);
    expect(view.needsReview).toBe(true);
    const types = await outboxTypes(db, order.id);
    expect(types.filter((type) => type === 'order.paid')).toHaveLength(1);
    expect(types.filter((type) => type === 'payment.requires_review')).toHaveLength(2);

    await orders.reviewOrder(order.id, 'Refunded the duplicate and the partial payment.');
    expect((await status(order.id)).needsReview).toBe(false);
  });

  it('indexes a single-signature permit payment built the same way as the web checkout', async () => {
    const order = await newOrder('7.5');
    const amount = 7_500_000n;
    const payer = Wallet.createRandom(local.chain.provider);
    await (await local.chain.deployer.sendTransaction({ to: payer.address, value: 10n ** 18n })).wait();
    await (await local.chain.usdc(local.usdc.address, local.chain.deployer as never).getFunction('mint')(payer.address, amount)).wait();

    const token = new Contract(local.usdc.address, [
      'function name() view returns (string)', 'function version() view returns (string)', 'function nonces(address) view returns (uint256)',
    ], local.chain.provider);
    const [name, version, nonce] = await Promise.all([
      token.getFunction('name')(), token.getFunction('version')(), token.getFunction('nonces')(payer.address),
    ]);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3_600);
    // Same EIP-712 domain and Permit type as web/src/wallet.ts. No approve transaction is sent.
    const signature = Signature.from(await payer.signTypedData(
      { name, version, chainId: 31337, verifyingContract: local.usdc.address },
      { Permit: [
        { name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' },
        { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
      ] },
      { owner: payer.address, spender: local.router.address, value: amount, nonce, deadline },
    ));
    const router = new Contract(local.router.address, ['function payWithPermit(bytes32,uint256,uint256,uint8,bytes32,bytes32)'], payer);
    await (await router.getFunction('payWithPermit')(order.evmReference, amount, deadline, signature.v, signature.r, signature.s)).wait();

    await local.chain.mine(FINALITY_DEPTH);
    await local.sync();
    const view = await status(order.id);
    expect(view.status).toBe('paid');
    expect(view.payments[0]).toMatchObject({ amount: '7.5', payer: payer.address, disposition: 'accepted' });
  });

  it('classifies a payment mined after the deadline as late, using the block timestamp', async () => {
    const order = (await orders.createOrder({ amount: '10', expiresInMinutes: 1 })).order;
    const latest = await local.chain.provider.getBlock('latest');
    await local.chain.provider.send('evm_setNextBlockTimestamp', [Math.max(latest!.timestamp, Math.floor(Date.now() / 1000)) + 120]);
    await local.pay(order.id, TEN_USDC);
    await local.chain.mine(FINALITY_DEPTH);
    await local.sync();

    const view = await status(order.id);
    // The wall-clock deadline has not passed yet, but the chain says the payment was mined after it.
    expect(view.payments[0]?.disposition).toBe('late');
    expect(view.settlement).toBe('unpaid');
    expect(await outboxTypes(db, order.id)).toEqual(['payment.requires_review']);
  });
});
