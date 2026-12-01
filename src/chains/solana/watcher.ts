import type { SolanaNetworkConfig } from '../../config.js';
import { transaction, type Db } from '../../db/pool.js';
import { USDC_DECIMALS } from '../../domain/amount.js';
import { finalizePayment, lockOrders, orphanPayment, recordObservation } from '../../domain/payments.js';
import { settleOrder } from '../../domain/settlement.js';
import type { JsonRpcClient } from '../rpc.js';
import { parseSolanaPayment, type SolanaTransaction } from './payment.js';

interface SignatureInfo {
  signature: string;
  slot: number;
  err: unknown;
  confirmationStatus?: 'processed' | 'confirmed' | 'finalized';
}

interface SignatureStatus {
  slot: number;
  err: unknown;
  confirmationStatus?: 'processed' | 'confirmed' | 'finalized';
}

/** A confirmed transaction that never finalizes and disappears from the cluster was on a dropped fork. */
const DROPPED_AFTER_MS = 120_000;

/**
 * Watches Solana Pay references of recent orders. Solana Pay identifies a payment by a unique reference key in the
 * transfer instruction, so each open order is looked up by its reference.
 *
 * Payments are recorded at 'confirmed' (shown to the merchant as "confirming") and promoted when the cluster
 * reports them 'finalized'. That gives Solana the same observed → finalized lifecycle as the EVM indexer.
 */
export function createSolanaWatcher({ db, network, rpc, webhooksEnabled }: {
  db: Db;
  network: SolanaNetworkConfig;
  rpc: JsonRpcClient;
  webhooksEnabled: boolean;
}) {
  const recipient = network.recipient;
  if (!recipient) throw new Error('Solana is not configured.');

  async function discover() {
    // Recent orders, including paid ones: a second payment on Solana after an EVM payment is still a duplicate
    // the merchant must see.
    const orders = (await db.query<{ id: string; solana_reference: string }>(
      `SELECT id, solana_reference FROM orders
       WHERE created_at > now() - interval '3 days'
         AND (expires_at IS NULL OR expires_at > now() - interval '24 hours')
       ORDER BY created_at DESC LIMIT 100`,
    )).rows;
    if (!orders.length) return 0;

    const signatureLists = await rpc.batch<SignatureInfo[]>(orders.map((order) => ({
      method: 'getSignaturesForAddress',
      params: [order.solana_reference, { commitment: 'confirmed', limit: 20 }],
    })));

    let observed = 0;
    for (const [index, order] of orders.entries()) {
      const candidates = (signatureLists[index] ?? []).filter((candidate) => candidate.err === null);
      if (!candidates.length) continue;

      const known = new Set((await db.query<{ tx_id: string }>(
        `SELECT tx_id FROM payments WHERE network = 'solana' AND order_id = $1 AND state <> 'orphaned'`,
        [order.id],
      )).rows.map((row) => row.tx_id));

      for (const candidate of candidates.reverse()) {
        if (known.has(candidate.signature)) continue;
        const data = await rpc.call<SolanaTransaction | null>('getTransaction', [candidate.signature, {
          commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 0,
        }]);
        if (!data) continue;
        const payment = parseSolanaPayment(data, candidate.signature, {
          reference: order.solana_reference, recipient: recipient!, mint: network.mint, decimals: USDC_DECIMALS,
        });
        if (!payment) continue;

        await transaction(db, async (tx) => {
          if (!(await lockOrders(tx, [order.id])).size) return;
          await recordObservation(tx, {
            network: 'solana',
            orderId: order.id,
            txId: candidate.signature,
            ordinal: 0,
            payer: payment.payer,
            amountAtomic: payment.amountAtomic,
            blockNumber: data.slot,
            blockHash: null,
            blockTime: data.blockTime === null ? null : new Date(data.blockTime * 1_000),
            finalized: candidate.confirmationStatus === 'finalized',
          });
          await settleOrder(tx, order.id, { webhooksEnabled });
        });
        observed++;
      }
    }
    return observed;
  }

  async function promote() {
    const pending = (await db.query<{ id: number; order_id: string; tx_id: string; first_observed_at: Date }>(
      `SELECT id, order_id, tx_id, first_observed_at FROM payments WHERE network = 'solana' AND state = 'observed' LIMIT 256`,
    )).rows;
    if (!pending.length) return;

    const { value: statuses } = await rpc.call<{ value: (SignatureStatus | null)[] }>('getSignatureStatuses', [
      pending.map((payment) => payment.tx_id), { searchTransactionHistory: true },
    ]);
    for (const [index, payment] of pending.entries()) {
      const status = statuses[index];
      const finalized = status?.confirmationStatus === 'finalized' && status.err === null;
      const dropped = !status && Date.now() - payment.first_observed_at.getTime() > DROPPED_AFTER_MS;
      if (!finalized && !dropped) continue;

      await transaction(db, async (tx) => {
        await lockOrders(tx, [payment.order_id]);
        const orderId = finalized
          ? await finalizePayment(tx, payment.id)
          : await orphanPayment(tx, payment.id, { reason: 'Transaction is no longer known to the cluster.' });
        if (orderId) await settleOrder(tx, orderId, { webhooksEnabled });
      });
    }
  }

  async function tick() {
    const [confirmedSlot, finalizedSlot] = await rpc.batch<number>([
      { method: 'getSlot', params: [{ commitment: 'confirmed' }] },
      { method: 'getSlot', params: [{ commitment: 'finalized' }] },
    ]);
    const observed = await discover();
    await promote();
    await db.query(
      `INSERT INTO chain_cursors (network, block_number, head_number, finalized_number) VALUES ('solana', $1, $2, $1)
       ON CONFLICT (network) DO UPDATE SET block_number = $1, head_number = $2, finalized_number = $1,
         last_error = NULL, updated_at = now()`,
      [finalizedSlot, confirmedSlot],
    );
    return { caughtUp: true, observed };
  }

  async function recordError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await db.query(
      `INSERT INTO chain_cursors (network, block_number, last_error, last_error_at) VALUES ('solana', 0, $1, now())
       ON CONFLICT (network) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = now()`,
      [message.slice(0, 500)],
    ).catch(() => undefined);
  }

  return { id: 'solana', tick, recordError };
}
