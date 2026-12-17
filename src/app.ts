import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { globalErrorHandler } from './middlewares/error.middleware';
import { createApiRouter } from './routes';
import type { AuthRouterOptions } from './routes/auth.routes';
import type { HealthProbes } from './services/health.service';
import type { createManagerInviteService } from './services/manager-invite.service';
import type { createManagerTeamService } from './services/manager-team.service';
import type { createOnboardingService } from './services/onboarding.service';
import type { createWeddingSettingsService } from './services/wedding-settings.service';
import { AppError } from './utils/AppError.util';

type AppOptions = {
  frontendOrigin?: string;
  trustProxy?: boolean;
  auth?: AuthRouterOptions;
  onboard?: ReturnType<typeof createOnboardingService>;
  managerInvite?: ReturnType<typeof createManagerInviteService>;
  managerTeam?: ReturnType<typeof createManagerTeamService>;
  weddingSettings?: ReturnType<typeof createWeddingSettingsService>;
};

export function createApp(probes: HealthProbes, options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy) app.set('trust proxy', 1);

  app.use(helmet());
  app.use((_request, response, next) => {
    response.vary('Origin');
    next();
  });
  app.use(cors({
    origin(origin, callback) {
      callback(null, Boolean(origin && origin === options.frontendOrigin));
    },
    credentials: true,
  }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/v1', createApiRouter(
    probes, options.auth, options.frontendOrigin, options.onboard, options.weddingSettings,
    options.managerInvite, options.managerTeam,
  ));
  app.use((_request, _response, next) => next(new AppError('RESOURCE_NOT_FOUND')));
  app.use(globalErrorHandler);
  return app;
}
