import { Router, type RequestHandler } from 'express';
import type { RedisReply } from 'rate-limit-redis';
import type { IndexedRedisSessionStore } from '../config/session.store';
import { createAuthController } from '../controllers/auth.controller';
import { requireAuth, validateAuthOrigin } from '../middlewares/auth.middleware';
import { createRateLimiter } from '../middlewares/rateLimit.middleware';
import type { createSessionMiddleware } from '../middlewares/session.middleware';
import type { createAuthService } from '../services/auth.service';

export type AuthRouterOptions = {
  store: IndexedRedisSessionStore;
  service: ReturnType<typeof createAuthService>;
  sendRedisCommand: (args: string[]) => Promise<RedisReply>;
  secret: string;
  cookieDomain?: string;
  allowLocalHttp?: boolean;
};

export function createAuthRouter(
  options: AuthRouterOptions,
  sessionAccess: ReturnType<typeof createSessionMiddleware>,
  generalLimiter: RequestHandler,
  frontendOrigin?: string,
) {
  const router = Router();
  const { store, service, sendRedisCommand } = options;
  const { middleware: loadSession, loadForVerifiedSignIn, cookieOptions, canUseSession } = sessionAccess;
  const authLimiter = createRateLimiter('AUTH_TIER', sendRedisCommand);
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
