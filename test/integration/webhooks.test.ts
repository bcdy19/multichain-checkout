import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { transaction, type Db } from '../../src/db/pool.js';
import { insertOutboxEvent } from '../../src/domain/settlement.js';
import { createWebhookDispatcher, MAX_ATTEMPTS, retryDelivery } from '../../src/webhooks/dispatcher.js';
import { EVENT_ID_HEADER, SIGNATURE_HEADER, verifySignature } from '../../src/webhooks/signature.js';
import { freshDatabase } from './harness.js';

const SECRET = 'whsec_integration_secret';

/** A merchant receiver that verifies signatures and processes each event ID once. */
function startReceiver() {
  const processed = new Map<string, number>();
  let mode: 'up' | 'down' | 'crash-after-processing' = 'up';
  let deliveries = 0;

  const server: Server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      deliveries++;
      if (mode === 'down') return response.writeHead(503).end();
      if (!verifySignature(SECRET, body, request.headers[SIGNATURE_HEADER] as string)) return response.writeHead(400).end();
      const eventId = request.headers[EVENT_ID_HEADER] as string;
      if (!processed.has(eventId)) processed.set(eventId, (processed.get(eventId) ?? 0) + 1);
      if (mode === 'crash-after-processing') return response.destroy();
      response.writeHead(204).end();
    });
  });

  return {
    server,
    processed,
    get deliveries() { return deliveries; },
    setMode(next: typeof mode) { mode = next; },
    async listen() {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks`;
    },
  };
}

let db: Db;
const receiver = startReceiver();
let dispatcher: ReturnType<typeof createWebhookDispatcher>;
let receiverUrl: string;

async function enqueue(type = 'order.paid') {
  return transaction(db, async (tx) => {
    const id = await insertOutboxEvent(tx, type, null, { order: { id: 'test' } });
    await tx.query('INSERT INTO webhook_deliveries (event_id) VALUES ($1)', [id]);
    return id;
  });
}

const delivery = async (eventId: string) =>
  (await db.query('SELECT status, attempts, last_status_code FROM webhook_deliveries WHERE event_id = $1', [eventId])).rows[0];
const makeDue = (eventId: string) => db.query('UPDATE webhook_deliveries SET next_attempt_at = now() WHERE event_id = $1', [eventId]);

beforeAll(async () => {
  db = await freshDatabase();
  receiverUrl = await receiver.listen();
  dispatcher = createWebhookDispatcher({ db, url: receiverUrl, secret: SECRET });
});

afterAll(async () => {
  receiver.server.close();
  await db?.end();
});

describe('webhook outbox', () => {
  it('retries with backoff while the receiver is down, then delivers once it recovers', async () => {
    const eventId = await enqueue();
    receiver.setMode('down');
    await dispatcher.tick();
    expect(await delivery(eventId)).toMatchObject({ status: 'pending', attempts: 1, last_status_code: 503 });

    // Not due yet: a second tick must not resend before the backoff elapses.
    const before = receiver.deliveries;
    await dispatcher.tick();
    expect(receiver.deliveries).toBe(before);

    receiver.setMode('up');
    await makeDue(eventId);
    await dispatcher.tick();
    expect(await delivery(eventId)).toMatchObject({ status: 'delivered', attempts: 2, last_status_code: 204 });
    expect(receiver.processed.get(eventId)).toBe(1);
  });

  it('is at-least-once: a lost acknowledgement causes a resend that the receiver deduplicates', async () => {
    const eventId = await enqueue();
    receiver.setMode('crash-after-processing');
    await dispatcher.tick();
    expect((await delivery(eventId)).status).toBe('pending');

    receiver.setMode('up');
    await makeDue(eventId);
    await dispatcher.tick();
    expect((await delivery(eventId)).status).toBe('delivered');
    expect(receiver.processed.get(eventId)).toBe(1);
  });

  it('gives up after the maximum number of attempts and can be resent manually', async () => {
    const eventId = await enqueue();
    receiver.setMode('down');
    await db.query('UPDATE webhook_deliveries SET attempts = $2 WHERE event_id = $1', [eventId, MAX_ATTEMPTS - 1]);
    await dispatcher.tick();
    expect(await delivery(eventId)).toMatchObject({ status: 'dead', attempts: MAX_ATTEMPTS });

    receiver.setMode('up');
    expect(await retryDelivery(db, eventId)).toBe(true);
    await dispatcher.tick();
    expect((await delivery(eventId)).status).toBe('delivered');
  });

  it('never hands the same delivery to two dispatchers at once', async () => {
    const ids = await Promise.all(Array.from({ length: 10 }, () => enqueue()));
    receiver.setMode('up');
    const before = receiver.deliveries;
    const second = createWebhookDispatcher({ db, url: receiverUrl, secret: SECRET });
    await Promise.all([dispatcher.tick(), second.tick(), dispatcher.tick(), second.tick()]);
    expect(receiver.deliveries - before).toBe(ids.length);
    for (const id of ids) expect((await delivery(id)).status).toBe('delivered');
  });
});
