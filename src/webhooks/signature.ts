import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'checkout-signature';
export const EVENT_ID_HEADER = 'checkout-event-id';

/**
 * `Checkout-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`
 * Signing the timestamp with the body lets receivers reject replays of old deliveries.
 */
export function signPayload(secret: string, body: string, timestamp = Math.floor(Date.now() / 1000)): string {
  const digest = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

export function verifySignature(secret: string, body: string, header: string | undefined, {
  toleranceSeconds = 300,
  now = Math.floor(Date.now() / 1000),
} = {}): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((part) => {
    const index = part.indexOf('=');
    return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }));
  const timestamp = Number(parts.t);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > toleranceSeconds) return false;
  if (typeof parts.v1 !== 'string' || !/^[0-9a-f]{64}$/.test(parts.v1)) return false;

  const expected = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}

/** 10s, 20s, 40s … capped at one hour, with ±20% jitter so retries from many events do not align. */
export function retryDelayMs(attempt: number, random = Math.random): number {
  const base = Math.min(3_600_000, 10_000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + random() * 0.4));
}
