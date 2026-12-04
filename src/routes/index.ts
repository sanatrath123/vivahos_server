import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller';
import type { HealthProbes } from '../services/health.service';
import { createAuthRouter, type AuthRouterOptions } from './auth.routes';

export function createApiRouter(probes: HealthProbes, auth?: AuthRouterOptions, frontendOrigin?: string) {
  const router = Router();
  router.get('/health', createHealthController(probes));
  if (auth) router.use('/auth', createAuthRouter(auth, frontendOrigin));
  return router;
}
