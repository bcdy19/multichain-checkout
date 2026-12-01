import type { Db } from '../db/pool.js';
import { EVENT_ID_HEADER, retryDelayMs, SIGNATURE_HEADER, signPayload } from './signature.js';

export const MAX_ATTEMPTS = 12;
const LEASE_SECONDS = 60;
const BATCH_SIZE = 20;

interface DueDelivery {
  event_id: string;
  attempts: number;
  payload: unknown;
}

/**
 * Delivers outbox events to the merchant's endpoint with at-least-once semantics.
 *
 * A delivery is leased by pushing `next_attempt_at` forward inside `FOR UPDATE SKIP LOCKED`, so several dispatcher
 * processes can run without sending the same event concurrently, and a crashed process's lease simply expires.
 * Receivers deduplicate by the event ID header; the example receiver in scripts/ shows how.
 */
export function createWebhookDispatcher({ db, url, secret, fetchImpl = fetch, timeoutMs = 5_000 }: {
  db: Db;
  url: string;
  secret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}) {
  async function claim(): Promise<DueDelivery[]> {
    return (await db.query<DueDelivery>(
      `UPDATE webhook_deliveries AS d SET next_attempt_at = now() + make_interval(secs => $1), updated_at = now()
       FROM outbox_events AS e
       WHERE d.event_id = e.id AND d.event_id IN (
         SELECT event_id FROM webhook_deliveries
         WHERE status = 'pending' AND next_attempt_at <= now()
         ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED
       )
       RETURNING d.event_id, d.attempts, e.payload`,
      [LEASE_SECONDS, BATCH_SIZE],
    )).rows;
  }

  async function deliver(delivery: DueDelivery) {
    const body = JSON.stringify(delivery.payload);
    const attempt = delivery.attempts + 1;
    let statusCode: number | null = null;
    let error: string | null = null;

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'multichain-checkout-webhooks/1',
          [EVENT_ID_HEADER]: delivery.event_id,
          [SIGNATURE_HEADER]: signPayload(secret, body),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      statusCode = response.status;
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) error = `HTTP ${response.status}`;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }

    if (!error) {
      await db.query(
        `UPDATE webhook_deliveries SET status = 'delivered', attempts = $2, last_status_code = $3, last_error = NULL,
           delivered_at = now(), updated_at = now() WHERE event_id = $1`,
        [delivery.event_id, attempt, statusCode],
      );
      return true;
    }

    const dead = attempt >= MAX_ATTEMPTS;
    await db.query(
      `UPDATE webhook_deliveries SET status = $2, attempts = $3, last_status_code = $4, last_error = $5,
         next_attempt_at = now() + make_interval(secs => $6), updated_at = now() WHERE event_id = $1`,
      [delivery.event_id, dead ? 'dead' : 'pending', attempt, statusCode, error.slice(0, 300), retryDelayMs(attempt) / 1000],
    );
    return false;
  }

  async function tick() {
    const due = await claim();
    await Promise.all(due.map(deliver));
    return { caughtUp: due.length < BATCH_SIZE, delivered: due.length };
  }

  return { id: 'webhooks', tick, recordError: async () => undefined };
}

/**
 * Queues a delivery for an immediate attempt (merchant console "Resend" button). A delivered event can be resent
 * too; receivers that deduplicate by event ID will acknowledge it without acting twice.
 */
export async function retryDelivery(db: Db, eventId: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE webhook_deliveries SET status = 'pending', next_attempt_at = now(), updated_at = now() WHERE event_id = $1`,
    [eventId],
  );
  return (result.rowCount ?? 0) > 0;
}
