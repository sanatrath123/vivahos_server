import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller';
import { createManagerInviteController } from '../controllers/manager-invite.controller';
import { createManagerTeamController, validateManagerTeamIds } from '../controllers/manager-team.controller';
import { createOnboardingController } from '../controllers/onboarding.controller';
import { createWeddingSettingsController, validateWeddingId } from '../controllers/wedding-settings.controller';
import { requireAuth, requireWeddingRole, validateAuthOrigin } from '../middlewares/auth.middleware';
import { createRateLimiter } from '../middlewares/rateLimit.middleware';
import { createSessionMiddleware } from '../middlewares/session.middleware';
import type { HealthProbes } from '../services/health.service';
import type { createManagerInviteService } from '../services/manager-invite.service';
import type { createManagerTeamService } from '../services/manager-team.service';
import type { createOnboardingService } from '../services/onboarding.service';
import type { createWeddingSettingsService } from '../services/wedding-settings.service';
import { weddingRoles } from '../types/auth';
import { createAuthRouter, type AuthRouterOptions } from './auth.routes';

export function createApiRouter(
  probes: HealthProbes,
  auth?: AuthRouterOptions,
  frontendOrigin?: string,
  onboard?: ReturnType<typeof createOnboardingService>,
  weddingSettings?: ReturnType<typeof createWeddingSettingsService>,
  managerInvite?: ReturnType<typeof createManagerInviteService>,
  managerTeam?: ReturnType<typeof createManagerTeamService>,
) {
  const router = Router();
  router.get('/health', createHealthController(probes));
  if (!auth) return router;

  const { store, secret, cookieDomain, allowLocalHttp, sendRedisCommand } = auth;
  const session = createSessionMiddleware(store, { secret, domain: cookieDomain, frontendOrigin, allowLocalHttp });
  const generalLimiter = createRateLimiter('GENERAL_API', sendRedisCommand, (request) => request.session?.user?.userId);
  const authLimiter = createRateLimiter('AUTH_TIER', sendRedisCommand);
  router.use('/auth', createAuthRouter(auth, session, generalLimiter, authLimiter, frontendOrigin));
  if (onboard) {
    router.post('/weddings/onboarding', validateAuthOrigin(frontendOrigin), session.middleware, generalLimiter,
      requireAuth, createOnboardingController(onboard));
  }
  if (weddingSettings) {
    const controller = createWeddingSettingsController(weddingSettings);
    router.get('/weddings/:weddingId', session.middleware, generalLimiter, requireAuth, validateWeddingId,
      requireWeddingRole(weddingRoles), controller.get);
    router.patch('/weddings/:weddingId', validateAuthOrigin(frontendOrigin), session.middleware, generalLimiter,
      requireAuth, validateWeddingId, requireWeddingRole(['ADMIN']), controller.patch);
  }
  if (managerInvite) {
    const controller = createManagerInviteController(managerInvite);
    router.get('/invites/manager/:managerInviteToken/preview', authLimiter, controller.preview);
    router.post('/invites/manager/:managerInviteToken/claim', validateAuthOrigin(frontendOrigin),
      authLimiter, session.middleware, requireAuth, controller.claim);
  }
  if (managerTeam) {
    const controller = createManagerTeamController(managerTeam);
    const base = '/weddings/:weddingId/managers';
    const admin = [session.middleware, generalLimiter, requireAuth, validateManagerTeamIds, requireWeddingRole(['ADMIN'])];
    const validateOrigin = validateAuthOrigin(frontendOrigin);
    router.get(base, ...admin, controller.list);
    router.post(`${base}/reset-invite`, validateOrigin, ...admin, controller.resetInvite);
    router.delete(`${base}/:managerId`, validateOrigin, ...admin, controller.remove);
  }
  return router;
}
