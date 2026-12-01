import type { Tx } from '../db/pool.js';
import type { PaymentState } from './settlement.js';

export interface Observation {
  network: string;
  orderId: string;
  txId: string;
  /** Position of this payment among matching payment events in the same transaction (stable across reorgs). */
  ordinal: number;
  payer: string | null;
  amountAtomic: string;
  blockNumber: number;
  blockHash: string | null;
  blockTime: Date | null;
  finalized: boolean;
}

export type ObservationOutcome = 'inserted' | 'reincluded' | 'finalized' | 'unchanged';

interface ExistingPayment {
  id: number;
  order_id: string;
  state: PaymentState;
  block_number: number | null;
  block_hash: string | null;
}

async function addEvent(tx: Tx, paymentId: number, kind: string, blockNumber: number | null, blockHash: string | null, detail: object = {}) {
  await tx.query(
    'INSERT INTO payment_events (payment_id, kind, block_number, block_hash, detail) VALUES ($1, $2, $3, $4, $5)',
    [paymentId, kind, blockNumber, blockHash, detail],
  );
}

/** Locks orders in a stable order so concurrent indexers cannot deadlock on the same pair of orders. */
export async function lockOrders(tx: Tx, orderIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(orderIds)].sort();
  if (!ids.length) return new Set();
  const result = await tx.query<{ id: string }>('SELECT id FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [ids]);
  return new Set(result.rows.map((row) => row.id));
}

/**
 * Upserts one payment observation. The (network, tx, ordinal) identity means a transaction that was reorged out
 * and later re-included updates its existing row instead of being counted twice.
 */
export async function recordObservation(tx: Tx, observation: Observation): Promise<ObservationOutcome> {
  const { network, txId, ordinal, blockNumber, blockHash, finalized } = observation;
  const existing = (await tx.query<ExistingPayment>(
    `SELECT id, order_id, state, block_number, block_hash FROM payments
     WHERE network = $1 AND tx_id = $2 AND tx_event_ordinal = $3 FOR UPDATE`,
    [network, txId, ordinal],
  )).rows[0];
  const state: PaymentState = finalized ? 'finalized' : 'observed';

  if (!existing) {
    const inserted = await tx.query<{ id: number }>(
      `INSERT INTO payments (order_id, network, tx_id, tx_event_ordinal, payer, amount_atomic, block_number, block_hash,
                             block_time, state, finalized_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10 = 'finalized' THEN now() END)
       RETURNING id`,
      [observation.orderId, network, txId, ordinal, observation.payer, observation.amountAtomic, blockNumber, blockHash,
        observation.blockTime, state],
    );
    const id = inserted.rows[0]!.id;
    await addEvent(tx, id, 'observed', blockNumber, blockHash);
    if (finalized) await addEvent(tx, id, 'finalized', blockNumber, blockHash);
    return 'inserted';
  }

  if (existing.state === 'finalized') return 'unchanged';

  const moved = existing.state === 'orphaned' || existing.block_number !== blockNumber || existing.block_hash !== blockHash;
  if (!moved && !finalized) return 'unchanged';

  await tx.query(
    `UPDATE payments SET state = $2, block_number = $3, block_hash = $4, block_time = COALESCE($5, block_time),
       finalized_at = CASE WHEN $2 = 'finalized' THEN now() END
     WHERE id = $1`,
    [existing.id, state, blockNumber, blockHash, observation.blockTime],
  );
  if (moved) {
    await addEvent(tx, existing.id, 'reincluded', blockNumber, blockHash, {
      previousBlockNumber: existing.block_number,
      previousBlockHash: existing.block_hash,
    });
  }
  if (finalized) await addEvent(tx, existing.id, 'finalized', blockNumber, blockHash);
  return moved ? 'reincluded' : 'finalized';
}

/** Marks every non-orphaned payment above `ancestor` as reorged out. Returns the affected order IDs. */
export async function orphanPaymentsAbove(tx: Tx, network: string, ancestor: number, reorgDepth: number) {
  const rows = (await tx.query<{ id: number; order_id: string; state: PaymentState; block_number: number; block_hash: string | null }>(
    `UPDATE payments AS p SET state = 'orphaned', disposition = NULL, finalized_at = NULL
     FROM (SELECT id, state AS previous_state FROM payments
           WHERE network = $1 AND block_number > $2 AND state <> 'orphaned' FOR UPDATE) AS old
     WHERE p.id = old.id
     RETURNING p.id, p.order_id, old.previous_state AS state, p.block_number, p.block_hash`,
    [network, ancestor],
  )).rows;
  for (const row of rows) {
    await addEvent(tx, row.id, 'reorged-out', row.block_number, row.block_hash, {
      commonAncestor: ancestor,
      reorgDepth,
      wasFinalized: row.state === 'finalized',
    });
  }
  return { orderIds: new Set(rows.map((row) => row.order_id)), finalityViolations: rows.filter((row) => row.state === 'finalized').length };
}

/** Finalizes observed payments at or below `blockNumber`. Only safe once those blocks are known to be canonical. */
export async function finalizePaymentsUpTo(tx: Tx, network: string, blockNumber: number) {
  const rows = (await tx.query<{ id: number; order_id: string; block_number: number; block_hash: string | null }>(
    `UPDATE payments SET state = 'finalized', finalized_at = now()
     WHERE network = $1 AND state = 'observed' AND block_number <= $2
     RETURNING id, order_id, block_number, block_hash`,
    [network, blockNumber],
  )).rows;
  for (const row of rows) await addEvent(tx, row.id, 'finalized', row.block_number, row.block_hash);
  return new Set(rows.map((row) => row.order_id));
}

export async function finalizePayment(tx: Tx, paymentId: number) {
  const row = (await tx.query<{ order_id: string; block_number: number; block_hash: string | null }>(
    `UPDATE payments SET state = 'finalized', finalized_at = now() WHERE id = $1 AND state = 'observed'
     RETURNING order_id, block_number, block_hash`,
    [paymentId],
  )).rows[0];
  if (row) await addEvent(tx, paymentId, 'finalized', row.block_number, row.block_hash);
  return row?.order_id ?? null;
}

export async function orphanPayment(tx: Tx, paymentId: number, detail: object) {
  const row = (await tx.query<{ order_id: string; block_number: number; block_hash: string | null }>(
    `UPDATE payments SET state = 'orphaned', disposition = NULL WHERE id = $1 AND state = 'observed'
     RETURNING order_id, block_number, block_hash`,
    [paymentId],
  )).rows[0];
  if (row) await addEvent(tx, paymentId, 'reorged-out', row.block_number, row.block_hash, detail);
  return row?.order_id ?? null;
}
