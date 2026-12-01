export class RpcError extends Error {
  constructor(readonly method: string, message: string, readonly code?: number) {
    super(`${method}: ${message}`);
    this.name = 'RpcError';
  }
}

export type FetchLike = typeof fetch;

export interface JsonRpcClient {
  call<T = unknown>(method: string, params?: unknown[]): Promise<T>;
  batch<T = unknown>(calls: { method: string; params?: unknown[] }[]): Promise<T[]>;
}

/** Minimal JSON-RPC 2.0 client with timeouts and batching. Every response is treated as untrusted input. */
export function createJsonRpcClient(url: string, { fetchImpl = fetch, timeoutMs = 10_000 } = {}): JsonRpcClient {
  let nextId = 1;

  async function post(body: unknown, label: string) {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new RpcError(label, `HTTP ${response.status}`);
    return response.json() as Promise<unknown>;
  }

  function unwrap<T>(method: string, body: unknown): T {
    if (!body || typeof body !== 'object') throw new RpcError(method, 'invalid response');
    const { error, result } = body as { error?: { message?: string; code?: number }; result?: unknown };
    if (error) throw new RpcError(method, error.message ?? 'request failed', error.code);
    if (!Object.hasOwn(body, 'result')) throw new RpcError(method, 'missing result');
    return result as T;
  }

  return {
    async call<T>(method: string, params: unknown[] = []) {
      return unwrap<T>(method, await post({ jsonrpc: '2.0', id: nextId++, method, params }, method));
    },
    async batch<T>(calls: { method: string; params?: unknown[] }[]) {
      if (!calls.length) return [];
      const firstId = nextId;
      nextId += calls.length;
      const body = await post(calls.map((call, index) => ({ jsonrpc: '2.0', id: firstId + index, method: call.method, params: call.params ?? [] })), 'batch');
      if (!Array.isArray(body)) throw new RpcError('batch', 'invalid batch response');
      const byId = new Map(body.map((entry) => [(entry as { id?: number })?.id, entry]));
      return calls.map((call, index) => unwrap<T>(call.method, byId.get(firstId + index)));
    },
  };
}
