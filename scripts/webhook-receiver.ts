/**
 * Example merchant webhook endpoint. Verifies the signature, ignores events it already processed, and can be told
 * to fail so you can watch the retries in the merchant console.
 *
 *   npm run demo:receiver               # accepts deliveries on http://127.0.0.1:4000/webhooks
 *   npm run demo:receiver -- --fail     # answers 503 until restarted without --fail
 *
 * Set WEBHOOK_URL=http://127.0.0.1:4000/webhooks and WEBHOOK_SECRET in .env for the checkout server.
 */
import { createServer } from 'node:http';
import { EVENT_ID_HEADER, SIGNATURE_HEADER, verifySignature } from '../src/webhooks/signature.js';

const secret = process.env.WEBHOOK_SECRET;
if (!secret) throw new Error('Set WEBHOOK_SECRET in .env (the same value the checkout server uses).');
const failing = process.argv.includes('--fail');
const port = Number(process.env.RECEIVER_PORT ?? 4000);

// A real merchant would keep this in its database, inside the same transaction as fulfilment.
const processed = new Set<string>();

createServer((request, response) => {
  if (request.method !== 'POST' || request.url !== '/webhooks') return response.writeHead(404).end();
  let body = '';
  request.setEncoding('utf8');
  request.on('data', (chunk: string) => { body += chunk; });
  request.on('end', () => {
    const eventId = String(request.headers[EVENT_ID_HEADER] ?? '');
    if (failing) {
      console.log(`✗ ${eventId}  answering 503 (--fail)`);
      return response.writeHead(503).end();
    }
    if (!verifySignature(secret, body, request.headers[SIGNATURE_HEADER] as string | undefined)) {
      console.log(`✗ ${eventId}  invalid signature`);
      return response.writeHead(400).end();
    }
    if (processed.has(eventId)) {
      console.log(`↺ ${eventId}  already processed, acknowledging only`);
      return response.writeHead(204).end();
    }
    processed.add(eventId);
    const event = JSON.parse(body) as { type: string; data: { order?: { id: string; amount: string } } };
    console.log(`✓ ${eventId}  ${event.type.padEnd(24)} order ${event.data.order?.id ?? '-'}  ${event.data.order?.amount ?? ''} USDC`);
    response.writeHead(204).end();
  });
}).listen(port, '127.0.0.1', () => console.log(`Webhook receiver on http://127.0.0.1:${port}/webhooks${failing ? ' (failing)' : ''}`));
