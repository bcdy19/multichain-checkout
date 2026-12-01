import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

const COOKIE = 'checkout_merchant';
const SESSION_SECONDS = 12 * 60 * 60;
const ATTEMPT_WINDOW_MS = 60_000;
const MAX_ATTEMPTS = 5;

const digest = (value: string) => createHash('sha256').update(value).digest();
const safeEqual = (candidate: string, expected: Buffer) => timingSafeEqual(digest(candidate), expected);

function readCookie(request: FastifyRequest): string | undefined {
  return request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
}

/**
 * Single-merchant authentication: a password-based console session (HttpOnly, SameSite=Strict cookie) and an
 * optional API key for server-to-server calls. With no password configured the console is open, which the config
 * only allows on a loopback host.
 */
export function createMerchantAuth({ password, apiKey, secureCookies, now = Date.now }: {
  password: string | null;
  apiKey: string | null;
  secureCookies: boolean;
  now?: () => number;
}) {
  const passwordHash = password ? digest(password) : null;
  const apiKeyHash = apiKey ? digest(apiKey) : null;
  const sessions = new Map<string, number>();
  const attempts = new Map<string, { count: number; until: number }>();

  function cookie(value: string, maxAge: number) {
    return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookies ? '; Secure' : ''}`;
  }

  function hasSession(request: FastifyRequest) {
    const token = readCookie(request);
    if (!token) return false;
    const expiresAt = sessions.get(token);
    if (expiresAt === undefined) return false;
    if (expiresAt <= now()) {
      sessions.delete(token);
      return false;
    }
    return true;
  }

  function hasApiKey(request: FastifyRequest) {
    const header = request.headers.authorization;
    return Boolean(apiKeyHash && header?.startsWith('Bearer ') && safeEqual(header.slice(7), apiKeyHash));
  }

  return {
    status(request: FastifyRequest) {
      return { required: Boolean(passwordHash), authenticated: !passwordHash || hasSession(request) };
    },

    isMerchant(request: FastifyRequest) {
      return hasApiKey(request) || !passwordHash || hasSession(request);
    },

    login(request: FastifyRequest, reply: FastifyReply, candidate: unknown): { ok: true } | { ok: false; status: 401 | 429; retryAfter?: number } {
      if (!passwordHash) return { ok: true };
      const at = now();
      const client = request.ip;
      const previous = attempts.get(client);
      const recent = previous && previous.until > at ? previous : { count: 0, until: at + ATTEMPT_WINDOW_MS };
      if (recent.count >= MAX_ATTEMPTS) return { ok: false, status: 429, retryAfter: Math.ceil((recent.until - at) / 1000) };

      if (typeof candidate !== 'string' || !safeEqual(candidate, passwordHash)) {
        attempts.set(client, { ...recent, count: recent.count + 1 });
        if (attempts.size > 1_000) attempts.delete(attempts.keys().next().value!);
        return { ok: false, status: 401 };
      }

      attempts.delete(client);
      for (const [token, expiresAt] of sessions) if (expiresAt <= at) sessions.delete(token);
      const token = randomBytes(32).toString('base64url');
      sessions.set(token, at + SESSION_SECONDS * 1000);
      reply.header('set-cookie', cookie(token, SESSION_SECONDS));
      return { ok: true };
    },

    logout(request: FastifyRequest, reply: FastifyReply) {
      const token = readCookie(request);
      if (token) sessions.delete(token);
      reply.header('set-cookie', cookie('', 0));
    },
  };
}

export type MerchantAuth = ReturnType<typeof createMerchantAuth>;
