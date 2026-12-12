import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller';
import { createOnboardingController } from '../controllers/onboarding.controller';
import { requireAuth, validateAuthOrigin } from '../middlewares/auth.middleware';
import { createRateLimiter } from '../middlewares/rateLimit.middleware';
import { createSessionMiddleware } from '../middlewares/session.middleware';
import type { HealthProbes } from '../services/health.service';
import type { createOnboardingService } from '../services/onboarding.service';
import { createAuthRouter, type AuthRouterOptions } from './auth.routes';

export function createApiRouter(
  probes: HealthProbes,
  auth?: AuthRouterOptions,
  frontendOrigin?: string,
  onboard?: ReturnType<typeof createOnboardingService>,
) {
  const router = Router();
  router.get('/health', createHealthController(probes));
  if (!auth) return router;

  const { store, secret, cookieDomain, allowLocalHttp, sendRedisCommand } = auth;
  const session = createSessionMiddleware(store, { secret, domain: cookieDomain, frontendOrigin, allowLocalHttp });
  const generalLimiter = createRateLimiter('GENERAL_API', sendRedisCommand, (request) => request.session?.user?.userId);
  router.use('/auth', createAuthRouter(auth, session, generalLimiter, frontendOrigin));
  if (onboard) {
    router.post('/weddings/onboarding', validateAuthOrigin(frontendOrigin), session.middleware, generalLimiter,
      requireAuth, createOnboardingController(onboard));
  }
  return router;
}
