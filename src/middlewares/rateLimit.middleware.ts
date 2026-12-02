import type { Request } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { AppError } from '../utils/AppError.util';

const limits = { STRICT_VERIFY: 5, AUTH_TIER: 15, HEAVY_WRITE: 30, GENERAL_API: 150 } as const;
type RateLimitTier = keyof typeof limits;

export function createRateLimiter(
  tier: RateLimitTier,
  sendCommand: (args: string[]) => Promise<RedisReply>,
  getUserId: (request: Request) => string | undefined = () => undefined,
) {
  const store = new RedisStore({ prefix: `rl:${tier}:`, sendCommand: (...args) => sendCommand(args) });
  // RedisStore loads scripts during construction and retries them on demand.
  void Promise.allSettled([store.incrementScriptSha, store.getScriptSha]);

  return rateLimit({
    windowMs: 15 * 60 * 1_000,
    limit: limits[tier],
    store,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    passOnStoreError: false,
    keyGenerator(request) {
      const ip = ipKeyGenerator(request.ip ?? request.socket.remoteAddress ?? 'unknown');
      const userId = tier === 'AUTH_TIER' ? undefined : getUserId(request);
      if (!userId) return ip;
      return tier === 'STRICT_VERIFY' ? `${userId}:${ip}` : userId;
    },
    handler(_request, _response, next) {
      next(new AppError('RATE_LIMIT_EXCEEDED'));
    },
  });
}
