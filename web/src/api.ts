export type OrderStatus = 'pending' | 'confirming' | 'paid' | 'expired';
export type PaymentState = 'observed' | 'finalized' | 'orphaned';
export type Disposition = 'accepted' | 'duplicate' | 'late' | 'unknown-time' | 'wrong-amount';

export interface Network {
  id: string;
  kind: 'solana' | 'evm';
  label: string;
  enabled: boolean;
  explorerBase: string | null;
  cluster?: string;
  chainId?: number;
  publicRpcUrl?: string;
  nativeCurrency?: { name: string; symbol: string; decimals: number };
  token: string | null;
  recipient: string | null;
  routerAddress?: string | null;
  finality?: { mode: 'tag'; tag: 'finalized' | 'safe' } | { mode: 'depth'; blocks: number };
}

export interface Config {
  merchantName: string;
  asset: string;
  webhooksEnabled: boolean;
  networks: Network[];
}

export interface Session {
  required: boolean;
  authenticated: boolean;
}

export interface PaymentEvent {
  kind: 'observed' | 'reorged-out' | 'reincluded' | 'finalized' | 'reclassified';
  blockNumber: number | null;
  blockHash: string | null;
  detail: Record<string, unknown>;
  at: string;
}

export interface Payment {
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

export interface WebhookDelivery {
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

export interface Order {
  id: string;
  amount: string;
  title: string | null;
  merchantReference: string | null;
  status: OrderStatus;
  expiresAt: string | null;
  createdAt: string;
  paidAt: string | null;
  solanaReference: string;
  evmReference: string;
  needsReview: boolean;
  payments: Payment[];
  webhooks?: WebhookDelivery[];
}

export interface Summary {
  paidVolume: string;
  paid: number;
  confirming: number;
  pending: number;
  review: number;
}

export interface NetworkStatus {
  network: string;
  indexedBlock: number;
  headBlock: number | null;
  finalizedBlock: number | null;
  lastReorgAt: string | null;
  lastReorgDepth: number | null;
  reorgCount: number;
  lastError: string | null;
  lastErrorAt: string | null;
  updatedAt: string;
}

export interface Checkout {
  id: string;
  title: string | null;
  amount: string;
  status: OrderStatus;
  expiresAt: string | null;
  solanaReference: string;
  evmReference: string;
  solanaPayUrl: string | null;
  payments: { network: string; txId: string; state: PaymentState; disposition: Disposition | null }[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init.body ? { 'content-type': 'application/json', ...init.headers } : init.headers,
  });
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new ApiError(response.status, body?.error ?? `Request failed (${response.status}).`);
  return body as T;
}

export const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(body) });
