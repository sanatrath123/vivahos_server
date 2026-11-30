import { createApp } from './app';
import { loadEnvironment } from './config/env.config';

function startServer() {
  const { NODE_ENV, PORT } = loadEnvironment(process.env);
  const host = '127.0.0.1';
  const server = createApp().listen(PORT, host);

  server.once('listening', () => {
    console.info(`VivahOS server listening on http://${host}:${PORT} (${NODE_ENV})`);
  });
  server.once('error', (error: NodeJS.ErrnoException) => {
    console.error(`VivahOS server failed to listen (${error.code ?? 'unknown error'})`);
    process.exitCode = 1;
  });

  function shutdown() {
    server.close((error) => {
      if (error) {
        console.error('VivahOS server failed to shut down');
        process.exitCode = 1;
      }
    });
  }

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

try {
  startServer();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'VivahOS server failed to start');
  process.exitCode = 1;
}
