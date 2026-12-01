import { createHash, randomUUID } from 'node:crypto';
import { transaction, type Db } from '../db/pool.js';
import { evmReference } from '../chains/evm/router.js';
import { createSolanaReference } from '../chains/solana/payment.js';
import { formatAtomic, toAtomic } from './amount.js';
import type { Disposition, PaymentState, Settlement } from './settlement.js';

export type OrderStatus = 'pending' | 'confirming' | 'paid' | 'expired';

export class ValidationError extends Error {
  override name = 'ValidationError';
}

export class IdempotencyConflictError extends Error {
  override name = 'IdempotencyConflictError';
  constructor() {
    super('This Idempotency-Key was already used with a different request.');
  }
}

export interface CreateOrderInput {
  amount: string;
  title?: string | null;
  merchantReference?: string | null;
  expiresInMinutes?: number | null;
}

export interface PaymentEvent {
  kind: string;
  blockNumber: number | null;
  blockHash: string | null;
  detail: Record<string, unknown>;
  at: string;
}

export interface PaymentView {
  id: string;
  network: string;
  txId: string;
  payer: string | null;
  amount: string;
  blockNumber: number | null;
  blockHash: string | null;
  blockTime: string | null;
  state: PaymentState;
  disposition: Disposition | null;
  firstObservedAt: string;
  finalizedAt: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  events: PaymentEvent[];
}

export interface OrderView {
  id: string;
  amount: string;
  amountAtomic: string;
  title: string | null;
  merchantReference: string | null;
  status: OrderStatus;
  settlement: Settlement;
  expiresAt: string | null;
  createdAt: string;
  paidAt: string | null;
  solanaReference: string;
  evmReference: string;
  needsReview: boolean;
  payments: PaymentView[];
}

export interface WebhookDeliveryView {
  eventId: string;
  type: string;
  createdAt: string;
  status: 'pending' | 'delivered' | 'dead' | 'not-configured';
  attempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  nextAttemptAt: string | null;
}

interface OrderRow {
  id: string;
  amount_atomic: string;
  title: string | null;
  merchant_reference: string | null;
  settlement: Settlement;
  expires_at: Date | null;
  created_at: Date;
  paid_at: Date | null;
  solana_reference: string;
  evm_reference: string;
  is_expired: boolean;
  payments: RawPayment[] | null;
}

interface RawPayment {
  id: number;
  network: string;
  tx_id: string;
  payer: string | null;
  amount_atomic: string;
  block_number: number | null;
  block_hash: string | null;
  block_time: string | null;
  state: PaymentState;
  disposition: Disposition | null;
  first_observed_at: string;
  finalized_at: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  events: { kind: string; block_number: number | null; block_hash: string | null; detail: Record<string, unknown>; created_at: string }[] | null;
}

const iso = (value: string | Date | null) => (value === null ? null : new Date(value).toISOString());

const orderSelect = `
  SELECT o.id, o.amount_atomic, o.title, o.merchant_reference, o.settlement, o.expires_at, o.created_at, o.paid_at,
         o.solana_reference, o.evm_reference, (o.expires_at IS NOT NULL AND o.expires_at <= now()) AS is_expired,
         (SELECT jsonb_agg(jsonb_build_object(
             'id', p.id, 'network', p.network, 'tx_id', p.tx_id, 'payer', p.payer, 'amount_atomic', p.amount_atomic::text,
             'block_number', p.block_number, 'block_hash', p.block_hash, 'block_time', p.block_time, 'state', p.state,
             'disposition', p.disposition, 'first_observed_at', p.first_observed_at, 'finalized_at', p.finalized_at,
             'reviewed_at', p.reviewed_at, 'review_note', p.review_note,
             'events', %EVENTS%
           ) ORDER BY p.first_observed_at, p.id)
          FROM payments p WHERE p.order_id = o.id) AS payments
  FROM orders o`;

const withEvents = orderSelect.replace('%EVENTS%', `(SELECT jsonb_agg(jsonb_build_object(
    'kind', e.kind, 'block_number', e.block_number, 'block_hash', e.block_hash, 'detail', e.detail, 'created_at', e.created_at
  ) ORDER BY e.id) FROM payment_events e WHERE e.payment_id = p.id)`);
const withoutEvents = orderSelect.replace('%EVENTS%', 'NULL');

function toView(row: OrderRow): OrderView {
  const payments: PaymentView[] = (row.payments ?? []).map((payment) => ({
    id: String(payment.id),
    network: payment.network,
    txId: payment.tx_id,
    payer: payment.payer,
    amount: formatAtomic(payment.amount_atomic),
    blockNumber: payment.block_number,
    blockHash: payment.block_hash,
    blockTime: iso(payment.block_time),
    state: payment.state,
    disposition: payment.disposition,
    firstObservedAt: iso(payment.first_observed_at)!,
    finalizedAt: iso(payment.finalized_at),
    reviewedAt: iso(payment.reviewed_at),
    reviewNote: payment.review_note,
    events: (payment.events ?? []).map((event) => ({
      kind: event.kind,
      blockNumber: event.block_number,
      blockHash: event.block_hash,
      detail: event.detail,
      at: iso(event.created_at)!,
    })),
  }));

  const status: OrderStatus = row.settlement === 'paid' ? 'paid'
    : row.settlement === 'confirming' ? 'confirming'
    : row.is_expired ? 'expired' : 'pending';

  return {
    id: row.id,
    amount: formatAtomic(row.amount_atomic),
    amountAtomic: row.amount_atomic,
    title: row.title,
    merchantReference: row.merchant_reference,
    status,
    settlement: row.settlement,
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at)!,
    paidAt: iso(row.paid_at),
    solanaReference: row.solana_reference,
    evmReference: row.evm_reference,
    needsReview: payments.some((payment) =>
      payment.state === 'finalized' && payment.disposition !== 'accepted' && payment.reviewedAt === null),
    payments,
  };
}

function optionalText(value: string | null | undefined, label: string, limit: number): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length > limit || trimmed.includes('\0')) throw new ValidationError(`${label} must be at most ${limit} characters.`);
  return trimmed || null;
}

export function createOrderService(db: Db) {
  async function getOrder(id: string, { events = true } = {}): Promise<OrderView | null> {
    const row = (await db.query<OrderRow>(`${events ? withEvents : withoutEvents} WHERE o.id = $1`, [id])).rows[0];
    return row ? toView(row) : null;
  }

  return {
    getOrder,

    async createOrder(input: CreateOrderInput, idempotencyKey?: string): Promise<{ order: OrderView; replayed: boolean }> {
      const amountAtomic = toAtomic(input.amount);
      const title = optionalText(input.title, 'Title', 90);
      const merchantReference = optionalText(input.merchantReference, 'Merchant reference', 80);
      const expires = input.expiresInMinutes ?? null;
      if (expires !== null && (!Number.isInteger(expires) || expires < 1 || expires > 10_080)) {
        throw new ValidationError('The payment window must be between 1 and 10080 minutes.');
      }
      const requestHash = createHash('sha256').update(JSON.stringify([amountAtomic, title, merchantReference, expires])).digest('hex');

      const { orderId, replayed } = await transaction(db, async (tx) => {
        if (idempotencyKey) {
          // Serialize requests that share a key so two concurrent retries cannot both create an order.
          await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [idempotencyKey]);
          const existing = (await tx.query<{ request_hash: string; order_id: string }>(
            'SELECT request_hash, order_id FROM idempotency_keys WHERE key = $1', [idempotencyKey],
          )).rows[0];
          if (existing) {
            if (existing.request_hash !== requestHash) throw new IdempotencyConflictError();
            return { orderId: existing.order_id, replayed: true };
          }
        }

        const id = randomUUID();
        await tx.query(
          `INSERT INTO orders (id, amount_atomic, solana_reference, evm_reference, title, merchant_reference, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::integer IS NULL THEN NULL ELSE now() + make_interval(mins => $7::integer) END)`,
          [id, amountAtomic, createSolanaReference(), evmReference(id), title, merchantReference, expires],
        );
        if (idempotencyKey) {
          await tx.query('INSERT INTO idempotency_keys (key, request_hash, order_id) VALUES ($1, $2, $3)', [idempotencyKey, requestHash, id]);
        }
        return { orderId: id, replayed: false };
      });

      return { order: (await getOrder(orderId))!, replayed };
    },

    async listOrders({ status, query, limit = 100 }: { status?: OrderStatus | 'review'; query?: string; limit?: number } = {}) {
      const conditions: string[] = [];
      const params: unknown[] = [];
      if (status === 'paid' || status === 'confirming') {
        params.push(status);
        conditions.push(`o.settlement = $${params.length}`);
      } else if (status === 'pending') {
        conditions.push(`o.settlement = 'unpaid' AND (o.expires_at IS NULL OR o.expires_at > now())`);
      } else if (status === 'expired') {
        conditions.push(`o.settlement = 'unpaid' AND o.expires_at <= now()`);
      } else if (status === 'review') {
        conditions.push(`EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.state = 'finalized'
                          AND p.disposition <> 'accepted' AND p.reviewed_at IS NULL)`);
      }
      if (query?.trim()) {
        params.push(`%${query.trim().replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
        conditions.push(`(o.title ILIKE $${params.length} OR o.merchant_reference ILIKE $${params.length} OR o.id::text ILIKE $${params.length})`);
      }
      params.push(Math.min(Math.max(limit, 1), 200));
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = (await db.query<OrderRow>(
        `${withoutEvents} ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT $${params.length}`, params,
      )).rows;
      return rows.map(toView);
    },

    async summary() {
      const row = (await db.query<{ paid_volume: string; paid: number; confirming: number; pending: number; review: number }>(
        `SELECT COALESCE(SUM(amount_atomic) FILTER (WHERE settlement = 'paid'), 0)::text AS paid_volume,
                COUNT(*) FILTER (WHERE settlement = 'paid')::int AS paid,
                COUNT(*) FILTER (WHERE settlement = 'confirming')::int AS confirming,
                COUNT(*) FILTER (WHERE settlement = 'unpaid' AND (expires_at IS NULL OR expires_at > now()))::int AS pending,
                (SELECT COUNT(DISTINCT order_id)::int FROM payments
                  WHERE state = 'finalized' AND disposition <> 'accepted' AND reviewed_at IS NULL) AS review
         FROM orders`,
      )).rows[0]!;
      return { paidVolume: formatAtomic(row.paid_volume), paid: row.paid, confirming: row.confirming, pending: row.pending, review: row.review };
    },

    async reviewOrder(id: string, note: string | null | undefined) {
      const reviewNote = optionalText(note, 'Review note', 400);
      const result = await db.query(
        `UPDATE payments SET reviewed_at = now(), review_note = $2
         WHERE order_id = $1 AND state = 'finalized' AND disposition <> 'accepted' AND reviewed_at IS NULL`,
        [id, reviewNote],
      );
      return { reviewed: result.rowCount ?? 0, order: await getOrder(id) };
    },

    async webhookDeliveries({ orderId, limit = 50 }: { orderId?: string; limit?: number } = {}): Promise<WebhookDeliveryView[]> {
      const rows = (await db.query<{
        id: string; type: string; created_at: Date; status: WebhookDeliveryView['status'] | null; attempts: number | null;
        last_status_code: number | null; last_error: string | null; delivered_at: Date | null; next_attempt_at: Date | null;
      }>(
        `SELECT e.id, e.type, e.created_at, d.status, d.attempts, d.last_status_code, d.last_error, d.delivered_at, d.next_attempt_at
         FROM outbox_events e LEFT JOIN webhook_deliveries d ON d.event_id = e.id
         WHERE ($1::uuid IS NULL OR e.order_id = $1)
         ORDER BY e.created_at DESC LIMIT $2`,
        [orderId ?? null, limit],
      )).rows;
      return rows.map((row) => ({
        eventId: row.id,
        type: row.type,
        createdAt: iso(row.created_at)!,
        status: row.status ?? 'not-configured',
        attempts: row.attempts ?? 0,
        lastStatusCode: row.last_status_code,
        lastError: row.last_error,
        deliveredAt: iso(row.delivered_at),
        nextAttemptAt: row.status === 'pending' ? iso(row.next_attempt_at) : null,
      }));
    },

    async networkStatus() {
      return (await db.query<{
        network: string; block_number: number; head_number: number | null; finalized_number: number | null;
        last_reorg_at: Date | null; last_reorg_depth: number | null; reorg_count: number; last_error: string | null;
        last_error_at: Date | null; updated_at: Date;
      }>('SELECT * FROM chain_cursors ORDER BY network')).rows.map((row) => ({
        network: row.network,
        indexedBlock: row.block_number,
        headBlock: row.head_number,
        finalizedBlock: row.finalized_number,
        lastReorgAt: iso(row.last_reorg_at),
        lastReorgDepth: row.last_reorg_depth,
        reorgCount: row.reorg_count,
        lastError: row.last_error,
        lastErrorAt: iso(row.last_error_at),
        updatedAt: iso(row.updated_at)!,
      }));
    },
  };
}

export type OrderService = ReturnType<typeof createOrderService>;
