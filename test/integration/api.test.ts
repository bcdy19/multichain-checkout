import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { readConfig } from '../../src/config.js';
import type { Db } from '../../src/db/pool.js';
import { createOrderService } from '../../src/domain/orders.js';
import { createMerchantAuth } from '../../src/http/auth.js';
import { buildApp } from '../../src/http/app.js';
import { freshDatabase } from './harness.js';

let db: Db;
let app: FastifyInstance;
const API_KEY = 'test-api-key-0123456789';

beforeAll(async () => {
  db = await freshDatabase();
  const config = readConfig({ MERCHANT_PASSWORD: 'correct horse', MERCHANT_API_KEY: API_KEY });
  app = await buildApp({
    db,
    config,
    orders: createOrderService(db),
    auth: createMerchantAuth({ password: config.merchantPassword, apiKey: config.merchantApiKey, secureCookies: false }),
  });
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

const auth = { authorization: `Bearer ${API_KEY}` };
const create = (body: object, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/orders', headers: { ...auth, ...headers }, payload: body });

describe('HTTP API', () => {
  it('requires merchant credentials for the merchant API but not for checkout', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/orders' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/orders', headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(401);

    const order = (await create({ amount: '12.5', merchantReference: 'INV-7' })).json();
    const checkout = await app.inject({ method: 'GET', url: `/api/checkout/${order.id}` });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json()).toMatchObject({ id: order.id, amount: '12.5', status: 'pending' });
    expect(checkout.json()).not.toHaveProperty('merchantReference');
  });

  it('signs a merchant in with the console password and rate limits guesses', async () => {
    const login = await app.inject({ method: 'POST', url: '/api/session', payload: { password: 'correct horse' } });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    expect((await app.inject({ method: 'GET', url: '/api/orders', headers: { cookie } })).statusCode).toBe(200);

    const statuses = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await app.inject({ method: 'POST', url: '/api/session', payload: { password: 'nope' }, remoteAddress: '10.0.0.9' })).statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('replays the original order for a repeated Idempotency-Key and rejects a reused key with a different body', async () => {
    const first = await create({ amount: '10' }, { 'idempotency-key': 'order-key-0001' });
    const retry = await create({ amount: '10' }, { 'idempotency-key': 'order-key-0001' });
    expect(first.statusCode).toBe(201);
    expect(retry.statusCode).toBe(200);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(retry.json().id).toBe(first.json().id);

    const conflict = await create({ amount: '11' }, { 'idempotency-key': 'order-key-0001' });
    expect(conflict.statusCode).toBe(422);
  });

  it('serializes concurrent requests that share an Idempotency-Key', async () => {
    const responses = await Promise.all(Array.from({ length: 5 }, () => create({ amount: '3' }, { 'idempotency-key': 'order-key-race' })));
    expect(new Set(responses.map((response) => response.json().id)).size).toBe(1);
    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
  });

  it('validates input and blocks cross-site writes', async () => {
    expect((await create({ amount: '1.0000001' })).statusCode).toBe(400);
    expect((await create({ amount: '1', extra: true })).statusCode).toBe(400);
    const crossSite = await app.inject({
      method: 'POST', url: '/api/orders', headers: { ...auth, 'sec-fetch-site': 'cross-site' }, payload: { amount: '1' },
    });
    expect(crossSite.statusCode).toBe(403);
  });
});
