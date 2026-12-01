import { randomUUID } from 'node:crypto';
import type { Tx } from '../db/pool.js';
import { formatAtomic } from './amount.js';

export type PaymentState = 'observed' | 'finalized' | 'orphaned';
export type Disposition = 'accepted' | 'duplicate' | 'late' | 'unknown-time' | 'wrong-amount';
export type Settlement = 'unpaid' | 'confirming' | 'paid';

export interface ClassifiablePayment {
  id: number;
  state: PaymentState;
  amountAtomic: string;
  blockTime: Date | null;
  firstObservedAt: Date;
}

export interface ClassifiableOrder {
  amountAtomic: string;
  expiresAt: Date | null;
}

export interface Classification {
  dispositions: Map<number, Disposition | null>;
  acceptedId: number | null;
  settlement: Settlement;
}

/**
 * Pure classification of every payment on an order. It is recomputed from scratch whenever any payment changes,
 * which keeps reorg handling simple: if the accepted payment is orphaned, the next valid one is promoted.
 *
 * - Only payments on the canonical chain (not orphaned) count.
 * - The deadline is judged by the chain's block time, not by when the indexer happened to see the payment.
 * - The first valid payment the service observed fulfils the order; later valid ones are duplicates for review.
 * - The order is 'paid' only when that payment is finalized. Until then it is 'confirming'.
 */
export function classify(order: ClassifiableOrder, payments: ClassifiablePayment[]): Classification {
  const dispositions = new Map<number, Disposition | null>();
  let accepted: ClassifiablePayment | null = null;

  const ordered = [...payments].sort((a, b) =>
    a.firstObservedAt.getTime() - b.firstObservedAt.getTime() || a.id - b.id);

  for (const payment of ordered) {
    if (payment.state === 'orphaned') {
      dispositions.set(payment.id, null);
    } else if (BigInt(payment.amountAtomic) !== BigInt(order.amountAtomic)) {
      dispositions.set(payment.id, 'wrong-amount');
    } else if (order.expiresAt && payment.blockTime === null) {
      dispositions.set(payment.id, 'unknown-time');
    } else if (order.expiresAt && payment.blockTime && payment.blockTime >= order.expiresAt) {
      dispositions.set(payment.id, 'late');
    } else if (!accepted) {
      accepted = payment;
      dispositions.set(payment.id, 'accepted');
    } else {
      dispositions.set(payment.id, 'duplicate');
    }
  }

  const settlement: Settlement = !accepted ? 'unpaid' : accepted.state === 'finalized' ? 'paid' : 'confirming';
  return { dispositions, acceptedId: accepted?.id ?? null, settlement };
}

export type OrderEventType =
  | 'order.payment_detected'
  | 'order.paid'
  | 'order.payment_reverted'
  | 'payment.requires_review';

/** Which merchant-facing event a settlement transition produces, if any. */
export function settlementEvent(previous: Settlement, next: Settlement): OrderEventType | null {
  if (previous === next) return null;
  if (next === 'paid') return 'order.paid';
  if (next === 'confirming') return previous === 'unpaid' ? 'order.payment_detected' : 'order.payment_reverted';
  return 'order.payment_reverted';
}

interface OrderRow {
  id: string;
  amount_atomic: string;
  merchant_reference: string | null;
  expires_at: Date | null;
  settlement: Settlement;
}

interface PaymentRow {
  id: number;
  network: string;
  tx_id: string;
  payer: string | null;
  amount_atomic: string;
  block_number: number | null;
  block_hash: string | null;
  block_time: Date | null;
  state: PaymentState;
  disposition: Disposition | null;
  first_observed_at: Date;
  review_event_at: Date | null;
}

function paymentPayload(payment: PaymentRow, disposition: Disposition | null) {
  return {
    id: String(payment.id),
    network: payment.network,
    txId: payment.tx_id,
    payer: payment.payer,
    amount: formatAtomic(payment.amount_atomic),
    blockNumber: payment.block_number,
    blockHash: payment.block_hash,
    state: payment.state,
    disposition,
  };
}

export async function insertOutboxEvent(tx: Tx, type: string, orderId: string | null, data: unknown) {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  await tx.query(
    'INSERT INTO outbox_events (id, type, order_id, payload, created_at) VALUES ($1, $2, $3, $4, $5)',
    [id, type, orderId, { id, type, createdAt, data }, createdAt],
  );
  return id;
}

/**
 * Re-derives dispositions and the order's settlement inside the caller's transaction, then writes outbox events
 * for any transition. Callers must already hold the change they made to `payments` in the same transaction.
 */
export async function settleOrder(tx: Tx, orderId: string, { webhooksEnabled }: { webhooksEnabled: boolean }) {
  const orderResult = await tx.query<OrderRow>(
    'SELECT id, amount_atomic, merchant_reference, expires_at, settlement FROM orders WHERE id = $1 FOR UPDATE',
    [orderId],
  );
  const order = orderResult.rows[0];
  if (!order) return;

  const payments = (await tx.query<PaymentRow>(
    `SELECT id, network, tx_id, payer, amount_atomic, block_number, block_hash, block_time, state, disposition,
            first_observed_at, review_event_at
     FROM payments WHERE order_id = $1 ORDER BY id FOR UPDATE`,
    [orderId],
  )).rows;

  const result = classify(
    { amountAtomic: order.amount_atomic, expiresAt: order.expires_at },
    payments.map((payment) => ({
      id: payment.id,
      state: payment.state,
      amountAtomic: payment.amount_atomic,
      blockTime: payment.block_time,
      firstObservedAt: payment.first_observed_at,
    })),
  );

  // Demote before promoting so the "one accepted payment per order" unique index never sees two at once.
  const changed = payments.filter((payment) => result.dispositions.get(payment.id) !== payment.disposition);
  changed.sort((a, b) => Number(result.dispositions.get(a.id) === 'accepted') - Number(result.dispositions.get(b.id) === 'accepted'));
  for (const payment of changed) {
    const next = result.dispositions.get(payment.id) ?? null;
    await tx.query('UPDATE payments SET disposition = $2 WHERE id = $1', [payment.id, next]);
    if (payment.disposition !== null && next !== null) {
      await tx.query(
        `INSERT INTO payment_events (payment_id, kind, block_number, block_hash, detail)
         VALUES ($1, 'reclassified', $2, $3, $4)`,
        [payment.id, payment.block_number, payment.block_hash, { from: payment.disposition, to: next }],
      );
    }
  }

  const orderPayload = (settlement: Settlement) => ({
    id: order.id,
    amount: formatAtomic(order.amount_atomic),
    merchantReference: order.merchant_reference,
    settlement,
  });
  const events: { type: string; data: unknown }[] = [];

  if (result.settlement !== order.settlement) {
    await tx.query(
      `UPDATE orders SET settlement = $2,
         paid_at = CASE WHEN $2 = 'paid' THEN COALESCE(paid_at, now()) ELSE NULL END
       WHERE id = $1`,
      [orderId, result.settlement],
    );
    const type = settlementEvent(order.settlement, result.settlement);
    const accepted = payments.find((payment) => payment.id === result.acceptedId);
    if (type) {
      events.push({
        type,
        data: {
          order: orderPayload(result.settlement),
          previousSettlement: order.settlement,
          payment: accepted ? paymentPayload(accepted, 'accepted') : null,
        },
      });
    }
    if (order.settlement === 'paid') {
      // Finality said this could not happen. Surface it loudly instead of hiding it.
      console.error(`Order ${orderId} left 'paid' after a reorg deeper than the configured finality.`);
    }
  }

  // A finalized payment the merchant must look at (duplicate, late, wrong amount) is announced exactly once.
  for (const payment of payments) {
    const disposition = result.dispositions.get(payment.id) ?? null;
    if (payment.state !== 'finalized' || disposition === null || disposition === 'accepted' || payment.review_event_at) continue;
    await tx.query('UPDATE payments SET review_event_at = now() WHERE id = $1', [payment.id]);
    events.push({
      type: 'payment.requires_review',
      data: { order: orderPayload(result.settlement), payment: paymentPayload(payment, disposition) },
    });
  }

  for (const event of events) {
    const eventId = await insertOutboxEvent(tx, event.type, orderId, event.data);
    if (webhooksEnabled) await tx.query('INSERT INTO webhook_deliveries (event_id) VALUES ($1)', [eventId]);
  }
}
