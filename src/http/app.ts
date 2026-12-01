import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/pool.js';
import { InvalidAmountError, USDC_DECIMALS } from '../domain/amount.js';
import { IdempotencyConflictError, ValidationError, type OrderService, type OrderView } from '../domain/orders.js';
import { isSolanaAddress, solanaPayUrl } from '../chains/solana/payment.js';
import { associatedTokenAddress, buildSolanaPayTransfer } from '../chains/solana/transfer.js';
import type { JsonRpcClient } from '../chains/rpc.js';
import { PAYMENT_RECEIVED_TOPIC } from '../chains/evm/router.js';
import { retryDelivery } from '../webhooks/dispatcher.js';
import type { MerchantAuth } from './auth.js';

const uuid = z.string().uuid();
const createOrderBody = z.object({
  amount: z.string().max(40),
  title: z.string().max(200).nullish(),
  merchantReference: z.string().max(200).nullish(),
  expiresInMinutes: z.number().int().nullish(),
}).strict();
const listQuery = z.object({
  status: z.enum(['pending', 'confirming', 'paid', 'expired', 'review']).optional(),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message);
  }
}

export function publicNetworks(config: AppConfig) {
  return [
    {
      id: config.solana.id,
      kind: config.solana.kind,
      label: config.solana.label,
      enabled: config.solana.enabled,
      explorerBase: config.solana.explorerBase,
      cluster: config.solana.cluster,
      token: config.solana.mint,
      recipient: config.solana.recipient,
    },
    ...config.evm.map((network) => ({
      id: network.id,
      kind: network.kind,
      label: network.label,
      enabled: network.enabled,
      chainId: network.chainId,
      explorerBase: network.explorerBase,
      publicRpcUrl: network.publicRpcUrl,
      nativeCurrency: network.nativeCurrency,
      token: network.token,
      recipient: network.recipient,
      routerAddress: network.routerAddress,
      finality: network.finality,
    })),
  ];
}

/** What a customer may see: no merchant reference, review notes, or internal lifecycle detail. */
function checkoutView(order: OrderView, config: AppConfig) {
  const payable = order.status === 'pending';
  return {
    id: order.id,
    title: order.title,
    amount: order.amount,
    status: order.status,
    expiresAt: order.expiresAt,
    solanaReference: order.solanaReference,
    evmReference: order.evmReference,
    solanaPayUrl: payable && config.solana.recipient
      ? solanaPayUrl({ recipient: config.solana.recipient, mint: config.solana.mint, amount: order.amount, reference: order.solanaReference, label: order.title ?? undefined })
      : null,
    payments: order.payments.map((payment) => ({
      network: payment.network,
      txId: payment.txId,
      state: payment.state,
      disposition: payment.disposition,
    })),
  };
}

export async function buildApp({ db, config, orders, auth, solanaRpc }: {
  db: Db;
  config: AppConfig;
  orders: OrderService;
  auth: MerchantAuth;
  /** Needed only to build Solana Pay transaction requests (recent blockhash, merchant token account lookup). */
  solanaRpc?: JsonRpcClient;
}) {
  const app = Fastify({ logger: false, trustProxy: false, bodyLimit: 16_384 });

  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });

  // Browser requests that change state must come from this origin. API-key clients do not send Sec-Fetch-Site.
  app.addHook('onRequest', async (request) => {
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const site = request.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Cross-site requests are not allowed.');
  });

  const requireMerchant = async (request: FastifyRequest) => {
    if (!auth.isMerchant(request)) throw new HttpError(401, 'Sign in to the merchant console.');
  };

  app.setErrorHandler((error: Error & { statusCode?: number; validation?: unknown }, request: FastifyRequest, reply: FastifyReply) => {
    if (error instanceof HttpError) return reply.code(error.statusCode).send({ error: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ error: error.issues[0]?.message ?? 'Invalid request.' });
    if (error instanceof ValidationError || error instanceof InvalidAmountError) return reply.code(400).send({ error: error.message });
    if (error instanceof IdempotencyConflictError) return reply.code(422).send({ error: error.message });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: error.message });
    console.error(`${request.method} ${request.url} failed:`, error);
    return reply.code(500).send({ error: 'Unable to process this request.' });
  });

  app.get('/api/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });

  app.get('/api/config', async () => ({
    merchantName: config.merchantName,
    asset: 'USDC',
    webhooksEnabled: Boolean(config.webhook),
    paymentTopic: PAYMENT_RECEIVED_TOPIC,
    networks: publicNetworks(config),
  }));

  app.get('/api/session', async (request) => auth.status(request));
  app.post('/api/session', async (request, reply) => {
    const { password } = z.object({ password: z.string().max(200) }).parse(request.body ?? {});
    const result = auth.login(request, reply, password);
    if (!result.ok) {
      if (result.retryAfter) reply.header('retry-after', result.retryAfter);
      throw new HttpError(result.status, result.status === 429 ? 'Too many sign-in attempts. Try again shortly.' : 'Incorrect password.');
    }
    return { authenticated: true };
  });
  app.delete('/api/session', async (request, reply) => {
    auth.logout(request, reply);
    return { authenticated: false };
  });

  // ---- Merchant API ----

  app.post('/api/orders', { preHandler: requireMerchant }, async (request, reply) => {
    const body = createOrderBody.parse(request.body);
    const key = request.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || key.length < 8 || key.length > 200)) {
      throw new HttpError(400, 'Idempotency-Key must be 8 to 200 characters.');
    }
    const { order, replayed } = await orders.createOrder(body, key);
    if (replayed) reply.header('idempotent-replayed', 'true');
    return reply.code(replayed ? 200 : 201).send(order);
  });

  app.get('/api/orders', { preHandler: requireMerchant }, async (request) => {
    const query = listQuery.parse(request.query);
    return orders.listOrders({ status: query.status, query: query.q, limit: query.limit });
  });

  app.get('/api/summary', { preHandler: requireMerchant }, async () => orders.summary());

  app.get<{ Params: { id: string } }>('/api/orders/:id', { preHandler: requireMerchant }, async (request) => {
    const order = uuid.safeParse(request.params.id).success ? await orders.getOrder(request.params.id) : null;
    if (!order) throw new HttpError(404, 'Order not found.');
    return { ...order, webhooks: await orders.webhookDeliveries({ orderId: order.id }) };
  });

  app.post<{ Params: { id: string } }>('/api/orders/:id/review', { preHandler: requireMerchant }, async (request) => {
    if (!uuid.safeParse(request.params.id).success) throw new HttpError(404, 'Order not found.');
    const { note } = z.object({ note: z.string().max(1000).nullish() }).parse(request.body ?? {});
    const { order } = await orders.reviewOrder(request.params.id, note);
    if (!order) throw new HttpError(404, 'Order not found.');
    return order;
  });

  app.get('/api/networks/status', { preHandler: requireMerchant }, async () => orders.networkStatus());

  app.get('/api/webhooks', { preHandler: requireMerchant }, async () => orders.webhookDeliveries({ limit: 100 }));

  app.post<{ Params: { eventId: string } }>('/api/webhooks/:eventId/retry', { preHandler: requireMerchant }, async (request) => {
    if (!config.webhook) throw new HttpError(409, 'Set WEBHOOK_URL to deliver webhooks.');
    if (!uuid.safeParse(request.params.eventId).success || !(await retryDelivery(db, request.params.eventId))) {
      throw new HttpError(404, 'Delivery not found.');
    }
    return { queued: true };
  });

  // ---- Public checkout ----

  app.get<{ Params: { id: string } }>('/api/checkout/:id', async (request) => {
    const order = uuid.safeParse(request.params.id).success ? await orders.getOrder(request.params.id, { events: false }) : null;
    if (!order) throw new HttpError(404, 'Checkout not found.');
    return checkoutView(order, config);
  });

  app.get<{ Params: { id: string } }>('/api/checkout/:id/qr', async (request, reply) => {
    const order = uuid.safeParse(request.params.id).success ? await orders.getOrder(request.params.id, { events: false }) : null;
    if (!order) throw new HttpError(404, 'Checkout not found.');
    const url = checkoutView(order, config).solanaPayUrl;
    if (!url) throw new HttpError(409, 'This checkout does not accept a Solana payment right now.');
    return reply.type('image/png').send(await QRCode.toBuffer(url, { width: 256, margin: 2 }));
  });

  // Solana Pay transaction request (https://docs.solanapay.com/spec#specification-transaction-request).
  // GET describes the merchant; POST { account } returns an unsigned transfer that carries the order reference.
  // The checkout page uses it to pay from a browser extension wallet, which cannot scan a QR code.
  app.get<{ Params: { id: string } }>('/api/checkout/:id/solana-pay', async () => ({ label: config.merchantName, icon: null }));

  app.post<{ Params: { id: string }; Body: unknown }>('/api/checkout/:id/solana-pay', async (request) => {
    const order = uuid.safeParse(request.params.id).success ? await orders.getOrder(request.params.id, { events: false }) : null;
    if (!order) throw new HttpError(404, 'Checkout not found.');
    const recipient = config.solana.recipient;
    if (!recipient || !checkoutView(order, config).solanaPayUrl) throw new HttpError(409, 'This checkout does not accept a Solana payment right now.');
    if (!solanaRpc) throw new HttpError(503, 'Solana transaction requests are not configured.');

    const account = (request.body as { account?: unknown } | null)?.account;
    if (!isSolanaAddress(account)) throw new HttpError(400, 'account must be a Solana address.');
    if (account === recipient) throw new HttpError(400, 'Switch to the paying wallet. This is the merchant account.');

    const [blockhash, merchantAccount] = await solanaRpc.batch<unknown>([
      { method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] },
      { method: 'getAccountInfo', params: [associatedTokenAddress(recipient, config.solana.mint), { encoding: 'base64', commitment: 'confirmed' }] },
    ]) as [{ value: { blockhash: string } }, { value: unknown }];

    const { transaction } = buildSolanaPayTransfer({
      payer: account,
      recipient,
      mint: config.solana.mint,
      decimals: USDC_DECIMALS,
      amountAtomic: BigInt(order.amountAtomic),
      reference: order.solanaReference,
      recentBlockhash: blockhash.value.blockhash,
      createRecipientAccount: merchantAccount.value === null,
    });
    return { transaction: transaction.toString('base64'), message: `Pay ${order.amount} USDC to ${config.merchantName}` };
  });

  app.all('/api/*', async () => {
    throw new HttpError(404, 'Not found.');
  });

  // ---- Web app (built by `npm run build`) ----
  const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  if (existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false });
    app.get('/*', async (_request, reply) => reply.sendFile('index.html'));
  }

  return app;
}
