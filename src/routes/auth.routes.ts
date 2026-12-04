import { Router } from 'express';
import type { RedisReply } from 'rate-limit-redis';
import type { IndexedRedisSessionStore } from '../config/session.store';
import { createAuthController } from '../controllers/auth.controller';
import { requireAuth, validateAuthOrigin } from '../middlewares/auth.middleware';
import { createRateLimiter } from '../middlewares/rateLimit.middleware';
import { createSessionMiddleware } from '../middlewares/session.middleware';
import type { createAuthService } from '../services/auth.service';

export type AuthRouterOptions = {
  store: IndexedRedisSessionStore;
  service: ReturnType<typeof createAuthService>;
  sendRedisCommand: (args: string[]) => Promise<RedisReply>;
  secret: string;
  cookieDomain?: string;
  allowLocalHttp?: boolean;
};

export function createAuthRouter(options: AuthRouterOptions, frontendOrigin?: string) {
  const router = Router();
  const { store, service, sendRedisCommand, secret, cookieDomain, allowLocalHttp } = options;
  const { middleware: loadSession, loadForVerifiedSignIn, cookieOptions, canUseSession } = createSessionMiddleware(
    store, { secret, domain: cookieDomain, frontendOrigin, allowLocalHttp },
  );
  const authLimiter = createRateLimiter('AUTH_TIER', sendRedisCommand);
  const generalLimiter = createRateLimiter('GENERAL_API', sendRedisCommand, (request) => request.session?.user?.userId);
  const validateOrigin = validateAuthOrigin(frontendOrigin);
  const controller = createAuthController(service, store, cookieOptions, canUseSession);

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });
  router.post('/google', authLimiter, validateOrigin, controller.prepareSignIn, loadForVerifiedSignIn, controller.completeSignIn);
  router.get('/me', loadSession, generalLimiter, requireAuth, controller.me);
  router.post('/logout', validateOrigin, loadSession, generalLimiter, requireAuth, controller.logout);
  return router;
}
