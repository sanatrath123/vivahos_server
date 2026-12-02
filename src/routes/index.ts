import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller';
import type { HealthProbes } from '../services/health.service';

export function createApiRouter(probes: HealthProbes) {
  const router = Router();
  router.get('/health', createHealthController(probes));
  return router;
}
