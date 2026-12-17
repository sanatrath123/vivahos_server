import { createApp } from './app';
import { createMongoConnection } from './config/db.config';
import { loadEnvironment } from './config/env.config';
import { createGoogleVerifier } from './config/google-auth.config';
import { createRedisConnection } from './config/redis.config';
import { IndexedRedisSessionStore } from './config/session.store';
import { createGoogleUserRepository } from './models/auth.repository';
import { createManagerInviteRepository } from './models/manager-invite.repository';
import { createManagerTeamRepository } from './models/manager-team.repository';
import { createWeddingRepository } from './models/wedding.repository';
import { createWeddingSettingsRepository } from './models/wedding-settings.repository';
import { createAuthService } from './services/auth.service';
import { createManagerInviteService } from './services/manager-invite.service';
import { createManagerTeamService } from './services/manager-team.service';
import { createOnboardingService } from './services/onboarding.service';
import { createWeddingSettingsService } from './services/wedding-settings.service';

function startServer(environment: ReturnType<typeof loadEnvironment>) {
  const { NODE_ENV, PORT, MONGODB_URI, REDIS_URL, FRONTEND_ORIGIN } = environment;
  const mongo = createMongoConnection(MONGODB_URI);
  const redis = createRedisConnection(REDIS_URL);
  const sessionStore = new IndexedRedisSessionStore(redis);
  const stopping = new AbortController();
  const host = NODE_ENV === 'development' ? 'localhost' : '127.0.0.1';
  const server = createApp(
    { mongodb: mongo.ping, redis: redis.ping },
    {
      frontendOrigin: FRONTEND_ORIGIN,
      trustProxy: NODE_ENV === 'production',
      onboard: createOnboardingService(createWeddingRepository(mongo.connection), sessionStore, FRONTEND_ORIGIN),
      weddingSettings: createWeddingSettingsService(
        createWeddingSettingsRepository(mongo.connection),
        (weddingId) => redis.sendCommand(['DEL', `cache:wedding:${weddingId}:ceremonies`]),
        FRONTEND_ORIGIN,
      ),
      managerInvite: createManagerInviteService(createManagerInviteRepository(mongo.connection), sessionStore),
      managerTeam: createManagerTeamService(createManagerTeamRepository(mongo.connection), sessionStore, FRONTEND_ORIGIN),
      auth: {
        service: createAuthService(createGoogleVerifier(environment.GOOGLE_CLIENT_ID), createGoogleUserRepository(mongo.connection)),
        store: sessionStore,
        sendRedisCommand: redis.sendCommand,
        secret: environment.SESSION_SECRET,
        cookieDomain: environment.SESSION_COOKIE_DOMAIN,
        allowLocalHttp: NODE_ENV === 'development',
      },
    },
  ).listen(PORT, host);

  server.once('listening', () => {
    console.info(`VivahOS server listening on http://${host}:${PORT} (${NODE_ENV})`);
    if (stopping.signal.aborted) return;

    void mongo.connect(stopping.signal).catch(() => {
      if (!stopping.signal.aborted) console.error('MongoDB connection could not be started');
    });
    void redis.connect().catch(() => {
      if (!stopping.signal.aborted) console.error('Redis connection could not be started');
    });
  });

  server.once('error', (error: NodeJS.ErrnoException) => {
    console.error(`VivahOS server failed to listen (${error.code ?? 'unknown error'})`);
    process.exitCode = 1;
    shutdown();
  });

  async function closeConnections() {
    const results = await Promise.allSettled([mongo.close(), Promise.resolve().then(redis.close)]);
    if (results.some((result) => result.status === 'rejected')) {
      console.error('VivahOS failed to close a service connection');
      process.exitCode = 1;
    }
  }

  function shutdown() {
    if (stopping.signal.aborted) return;
    stopping.abort();

    if (!server.listening) {
      void closeConnections();
      return;
    }

    const deadline = setTimeout(() => server.closeAllConnections(), 5_000).unref();
    server.close((error) => {
      clearTimeout(deadline);
      if (error) {
        console.error('VivahOS server failed to shut down');
        process.exitCode = 1;
      }
      void closeConnections();
    });
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function main() {
  let environment: ReturnType<typeof loadEnvironment>;
  try {
    environment = loadEnvironment(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid server environment');
    process.exitCode = 1;
    return;
  }

  try {
    startServer(environment);
  } catch {
    console.error('VivahOS server failed to start');
    process.exitCode = 1;
  }
}

main();
