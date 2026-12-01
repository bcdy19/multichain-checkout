import { getAddress, isHexString, toQuantity } from 'ethers';
import type { EvmNetworkConfig } from '../../config.js';
import { transaction, type Db, type Tx } from '../../db/pool.js';
import { finalizePaymentsUpTo, lockOrders, orphanPaymentsAbove, recordObservation } from '../../domain/payments.js';
import { settleOrder } from '../../domain/settlement.js';
import type { JsonRpcClient } from '../rpc.js';
import { decodePaymentLog, PAYMENT_RECEIVED_TOPIC, routerInterface, type DecodedPayment, type RpcLog } from './router.js';

export interface BlockHeader {
  number: number;
  hash: string;
  parentHash: string;
  timestamp: number;
}

interface Cursor {
  blockNumber: number;
  blockHash: string | null;
}

export interface TickResult {
  /** True when the cursor reached the chain head and there is nothing left to scan right now. */
  caughtUp: boolean;
  scanned?: { from: number; to: number };
  observed: number;
  reorg?: { commonAncestor: number; depth: number; orphanedOrders: number };
}

/** Thrown when the chain changed between two RPC calls of the same tick. The next tick starts over. */
class ChainMovedError extends Error {}

function parseHeader(raw: unknown): BlockHeader | null {
  if (!raw || typeof raw !== 'object') return null;
  const { number, hash, parentHash, timestamp } = raw as Record<string, unknown>;
  if (!isHexString(hash, 32) || !isHexString(parentHash, 32) || typeof number !== 'string' || typeof timestamp !== 'string') return null;
  const blockNumber = Number(number);
  const time = Number(timestamp);
  if (!Number.isSafeInteger(blockNumber) || !Number.isSafeInteger(time)) return null;
  return { number: blockNumber, hash: hash.toLowerCase(), parentHash: parentHash.toLowerCase(), timestamp: time };
}

/**
 * Follows one EVM chain and keeps the `payments` table in agreement with its canonical history.
 *
 * Every tick: (1) compare the stored cursor hash with the chain; on mismatch, walk back through stored block hashes
 * to the common ancestor and orphan everything above it; (2) read router logs for the next block range;
 * (3) in a single DB transaction, store payments, block hashes for the unfinalized window, finalize payments that
 * fell under the finality line, re-settle the affected orders and move the cursor. Because (3) is atomic, a crash
 * at any point leaves the cursor consistent with the stored payments, and a reorg that happened while the process
 * was down is found on the next start by step (1).
 */
export function createEvmIndexer({ db, network, rpc, webhooksEnabled }: {
  db: Db;
  network: EvmNetworkConfig;
  rpc: JsonRpcClient;
  webhooksEnabled: boolean;
}) {
  if (!network.routerAddress || network.deploymentBlock === null || !network.token || !network.recipient) {
    throw new Error(`${network.label} is not configured.`);
  }
  const router = getAddress(network.routerAddress);
  const deploymentBlock = network.deploymentBlock;
  const genesisCursor: Cursor = { blockNumber: deploymentBlock - 1, blockHash: null };
  let verified: Promise<void> | undefined;

  async function verifyNetwork() {
    const chainId = Number(await rpc.call<string>('eth_chainId'));
    if (chainId !== network.chainId) throw new Error(`${network.label}: RPC chain ID ${chainId} does not match ${network.chainId}.`);
    const [token, recipient] = await Promise.all(['token', 'recipient'].map(async (field) => {
      const result = await rpc.call<string>('eth_call', [{ to: router, data: routerInterface.encodeFunctionData(field) }, 'latest']);
      return routerInterface.decodeFunctionResult(field, result)[0] as string;
    }));
    if (token !== getAddress(network.token!) || recipient !== getAddress(network.recipient!)) {
      throw new Error(`${network.label}: router token or recipient does not match the configuration.`);
    }
  }

  async function header(tag: number | 'latest' | 'finalized' | 'safe'): Promise<BlockHeader | null> {
    const raw = await rpc.call('eth_getBlockByNumber', [typeof tag === 'number' ? toQuantity(tag) : tag, false]);
    return raw === null ? null : parseHeader(raw);
  }

  async function headers(numbers: number[]): Promise<Map<number, BlockHeader>> {
    const unique = [...new Set(numbers)].sort((a, b) => a - b);
    const result = new Map<number, BlockHeader>();
    for (let index = 0; index < unique.length; index += network.rpcBatchSize) {
      const chunk = unique.slice(index, index + network.rpcBatchSize);
      const raws = await rpc.batch(chunk.map((number) => ({ method: 'eth_getBlockByNumber', params: [toQuantity(number), false] })));
      raws.forEach((raw, position) => {
        const parsed = parseHeader(raw);
        if (!parsed || parsed.number !== chunk[position]) throw new ChainMovedError(`Block ${chunk[position]} is unavailable.`);
        result.set(parsed.number, parsed);
      });
    }
    return result;
  }

  async function finalizedNumber(head: BlockHeader): Promise<number> {
    if (network.finality.mode === 'depth') return head.number - network.finality.blocks;
    const finalized = await header(network.finality.tag);
    if (!finalized) throw new Error(`${network.label}: the RPC does not support the "${network.finality.tag}" block tag.`);
    return Math.min(finalized.number, head.number);
  }

  async function loadCursor(client: Pick<Db, 'query'> = db, lock = false): Promise<Cursor> {
    const row = (await client.query<{ block_number: number; block_hash: string | null }>(
      `SELECT block_number, block_hash FROM chain_cursors WHERE network = $1${lock ? ' FOR UPDATE' : ''}`,
      [network.id],
    )).rows[0];
    return row ? { blockNumber: row.block_number, blockHash: row.block_hash } : genesisCursor;
  }

  /** Optimistic concurrency: abort if another worker moved the cursor since this tick read it. */
  async function lockCursor(tx: Tx, expected: Cursor) {
    await tx.query(
      `INSERT INTO chain_cursors (network, block_number, block_hash) VALUES ($1, $2, $3) ON CONFLICT (network) DO NOTHING`,
      [network.id, genesisCursor.blockNumber, genesisCursor.blockHash],
    );
    const current = await loadCursor(tx, true);
    if (current.blockNumber !== expected.blockNumber || current.blockHash !== expected.blockHash) {
      throw new ChainMovedError('The cursor moved during this tick.');
    }
  }

  async function storedHashes(from: number, to: number): Promise<Map<number, string>> {
    const rows = (await db.query<{ number: number; hash: string }>(
      'SELECT number, hash FROM chain_blocks WHERE network = $1 AND number BETWEEN $2 AND $3',
      [network.id, from, to],
    )).rows;
    return new Map(rows.map((row) => [row.number, row.hash]));
  }

  /**
   * Walks back from the cursor until a stored hash matches the canonical chain. Blocks without a stored hash are
   * below the tracked window, i.e. already final, so they are treated as the common ancestor.
   */
  async function findCommonAncestor(cursor: Cursor, head: BlockHeader): Promise<number> {
    const stored = await storedHashes(Math.max(genesisCursor.blockNumber, cursor.blockNumber - 1_000), cursor.blockNumber);
    if (cursor.blockHash) stored.set(cursor.blockNumber, cursor.blockHash);

    for (let number = Math.min(cursor.blockNumber, head.number); number > genesisCursor.blockNumber; number--) {
      const expected = stored.get(number);
      if (!expected) return number;
      const canonical = number === head.number ? head : await header(number);
      if (canonical?.hash === expected) return number;
    }
    return genesisCursor.blockNumber;
  }

  async function settle(tx: Tx, orderIds: Iterable<string>) {
    for (const orderId of [...new Set(orderIds)].sort()) await settleOrder(tx, orderId, { webhooksEnabled });
  }

  async function rollback(cursor: Cursor, ancestor: number, head: BlockHeader, finalized: number): Promise<TickResult> {
    const ancestorHeader = ancestor >= deploymentBlock - 1 && ancestor >= 0 ? await header(ancestor) : null;
    const depth = cursor.blockNumber - ancestor;

    return transaction(db, async (tx) => {
      await lockCursor(tx, cursor);
      const affected = (await tx.query<{ order_id: string }>(
        `SELECT DISTINCT order_id FROM payments WHERE network = $1 AND block_number > $2 AND state <> 'orphaned'`,
        [network.id, ancestor],
      )).rows.map((row) => row.order_id);
      await lockOrders(tx, affected);
      const { orderIds, finalityViolations } = await orphanPaymentsAbove(tx, network.id, ancestor, depth);
      await tx.query('DELETE FROM chain_blocks WHERE network = $1 AND number > $2', [network.id, ancestor]);
      await tx.query(
        `UPDATE chain_cursors SET block_number = $2, block_hash = $3, head_number = $4, finalized_number = $5,
           last_reorg_at = now(), last_reorg_depth = $6, reorg_count = reorg_count + 1,
           last_error = $7, last_error_at = CASE WHEN $7::text IS NULL THEN last_error_at ELSE now() END, updated_at = now()
         WHERE network = $1`,
        [network.id, ancestor, ancestorHeader?.hash ?? null, head.number, finalized, depth,
          finalityViolations ? `Reorg of depth ${depth} replaced ${finalityViolations} finalized payment(s).` : null],
      );
      await settle(tx, orderIds);
      return { caughtUp: false, observed: 0, reorg: { commonAncestor: ancestor, depth, orphanedOrders: orderIds.size } };
    });
  }

  /** Numbers each payment within its transaction so a re-included transaction maps onto the same rows. */
  function withOrdinals(payments: DecodedPayment[]) {
    const seen = new Map<string, number>();
    return [...payments]
      .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex)
      .map((payment) => {
        const ordinal = seen.get(payment.txHash) ?? 0;
        seen.set(payment.txHash, ordinal + 1);
        return { ...payment, ordinal };
      });
  }

  async function scan(cursor: Cursor, head: BlockHeader, finalized: number): Promise<TickResult> {
    const from = cursor.blockNumber + 1;
    const to = Math.min(head.number, from + network.logBlockSpan - 1);

    const rawLogs = await rpc.call<RpcLog[]>('eth_getLogs', [{
      address: router,
      topics: [PAYMENT_RECEIVED_TOPIC],
      fromBlock: toQuantity(from),
      toBlock: toQuantity(to),
    }]);
    if (!Array.isArray(rawLogs)) throw new Error(`${network.label}: invalid eth_getLogs result.`);
    const decoded = rawLogs.map((log) => decodePaymentLog(log, router)).filter((log) => log !== null);

    // Hashes are tracked only above the finality line; below it the chain cannot change.
    const tracked: number[] = [];
    for (let number = Math.max(from, finalized + 1); number <= to; number++) tracked.push(number);
    const blocks = await headers([...tracked, to, from, ...decoded.map((log) => log.blockNumber)]);

    // The range must extend the chain we already stored, and every log must belong to the blocks we just read.
    const first = blocks.get(from)!;
    if (cursor.blockHash && first.parentHash !== cursor.blockHash) throw new ChainMovedError('Range does not extend the cursor.');
    for (let number = from + 1; number <= to; number++) {
      const block = blocks.get(number);
      const parent = blocks.get(number - 1);
      if (block && parent && block.parentHash !== parent.hash) throw new ChainMovedError('Block range is not contiguous.');
    }
    for (const log of decoded) {
      if (blocks.get(log.blockNumber)?.hash !== log.blockHash) throw new ChainMovedError('Log block hash changed.');
    }

    const settledThrough = Math.min(finalized, to);
    return transaction(db, async (tx) => {
      await lockCursor(tx, cursor);
      const finalizable = await tx.query<{ order_id: string }>(
        `SELECT DISTINCT order_id FROM payments WHERE network = $1 AND state = 'observed' AND block_number <= $2`,
        [network.id, settledThrough],
      );
      // Lock every order this transaction can touch up front, in one sorted batch, to avoid lock-order deadlocks.
      const known = await lockOrders(tx, [...decoded.map((log) => log.orderId), ...finalizable.rows.map((row) => row.order_id)]);
      const affected = new Set<string>();
      let observed = 0;

      for (const payment of withOrdinals(decoded)) {
        if (!known.has(payment.orderId)) continue; // Someone paid the router with a reference that is not ours.
        await recordObservation(tx, {
          network: network.id,
          orderId: payment.orderId,
          txId: payment.txHash,
          ordinal: payment.ordinal,
          payer: payment.payer,
          amountAtomic: payment.amountAtomic,
          blockNumber: payment.blockNumber,
          blockHash: payment.blockHash,
          blockTime: new Date(blocks.get(payment.blockNumber)!.timestamp * 1_000),
          finalized: payment.blockNumber <= finalized,
        });
        affected.add(payment.orderId);
        observed++;
      }

      for (const number of tracked) {
        const block = blocks.get(number)!;
        await tx.query(
          `INSERT INTO chain_blocks (network, number, hash, parent_hash) VALUES ($1, $2, $3, $4)
           ON CONFLICT (network, number) DO UPDATE SET hash = EXCLUDED.hash, parent_hash = EXCLUDED.parent_hash`,
          [network.id, number, block.hash, block.parentHash],
        );
      }

      for (const orderId of await finalizePaymentsUpTo(tx, network.id, settledThrough)) affected.add(orderId);

      await tx.query('DELETE FROM chain_blocks WHERE network = $1 AND number < $2', [network.id, settledThrough]);
      await tx.query(
        `UPDATE chain_cursors SET block_number = $2, block_hash = $3, head_number = $4, finalized_number = $5,
           last_error = NULL, updated_at = now()
         WHERE network = $1`,
        [network.id, to, blocks.get(to)!.hash, head.number, finalized],
      );
      await settle(tx, affected);
      return { caughtUp: to >= head.number, scanned: { from, to }, observed };
    });
  }

  async function catchUpFinality(cursor: Cursor, head: BlockHeader, finalized: number): Promise<TickResult> {
    const settledThrough = Math.min(finalized, cursor.blockNumber);
    return transaction(db, async (tx) => {
      await lockCursor(tx, cursor);
      const finalizable = await tx.query<{ order_id: string }>(
        `SELECT DISTINCT order_id FROM payments WHERE network = $1 AND state = 'observed' AND block_number <= $2`,
        [network.id, settledThrough],
      );
      await lockOrders(tx, finalizable.rows.map((row) => row.order_id));
      const affected = await finalizePaymentsUpTo(tx, network.id, settledThrough);
      await tx.query('DELETE FROM chain_blocks WHERE network = $1 AND number < $2', [network.id, settledThrough]);
      await tx.query(
        `UPDATE chain_cursors SET head_number = $2, finalized_number = $3, last_error = NULL, updated_at = now() WHERE network = $1`,
        [network.id, head.number, finalized],
      );
      await settle(tx, affected);
      return { caughtUp: true, observed: 0 };
    });
  }

  async function tick(): Promise<TickResult> {
    verified ??= verifyNetwork().catch((error: unknown) => {
      verified = undefined;
      throw error;
    });
    await verified;

    const head = await header('latest');
    if (!head) throw new Error(`${network.label}: latest block unavailable.`);
    const finalized = await finalizedNumber(head);
    const cursor = await loadCursor();

    try {
      if (cursor.blockHash || cursor.blockNumber > head.number) {
        const ancestor = await findCommonAncestor(cursor, head);
        if (ancestor < cursor.blockNumber) return await rollback(cursor, ancestor, head, finalized);
      }
      if (cursor.blockNumber < head.number) return await scan(cursor, head, finalized);
      return await catchUpFinality(cursor, head, finalized);
    } catch (error) {
      if (error instanceof ChainMovedError) return { caughtUp: false, observed: 0 };
      throw error;
    }
  }

  async function recordError(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    await db.query(
      `INSERT INTO chain_cursors (network, block_number, block_hash, last_error, last_error_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (network) DO UPDATE SET last_error = EXCLUDED.last_error, last_error_at = now()`,
      [network.id, genesisCursor.blockNumber, genesisCursor.blockHash, message.slice(0, 500)],
    ).catch(() => undefined);
  }

  return { id: network.id, tick, recordError };
}

export type EvmIndexer = ReturnType<typeof createEvmIndexer>;
