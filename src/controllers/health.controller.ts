import { checkHealth, type HealthData, type HealthProbes } from '../services/health.service';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

type HealthResponse = { success: true; message: string; data: HealthData };

export function createHealthController(probes: HealthProbes) {
  return asyncHandler<Record<string, never>, HealthResponse>(async (_request, response) => {
    response.set('Cache-Control', 'no-store');
    const data = await checkHealth(probes);
    if (!data) throw new AppError('SERVICE_UNAVAILABLE');

    response.status(200).json({ success: true, message: 'VivahOS API is healthy', data });
  });
}
