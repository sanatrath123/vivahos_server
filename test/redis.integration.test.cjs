const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const express = require('express');
const { createApp } = require('../dist/app');
const { createRedisConnection } = require('../dist/config/redis.config');
const { globalErrorHandler } = require('../dist/middlewares/error.middleware');
const { createRateLimiter } = require('../dist/middlewares/rateLimit.middleware');

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

async function listen(app, context) {
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('local Redis backs the four limit tiers, health, and outage behavior', { timeout: 15_000 }, async (context) => {
  const port = await freePort();
  const process = spawn('redis-server', [
    '--bind', '127.0.0.1', '--port', String(port), '--save', '', '--appendonly', 'no',
  ]);
  const processClosed = once(process, 'close');
  // Capture the result immediately so missing redis-server cannot reject unobserved.
  void processClosed.catch(() => {});
  context.after(async () => {
    process.kill();
    await processClosed;
  });
  let output = '';
  const ready = AbortSignal.timeout(5_000);
  await Promise.race([
    (async () => {
      while (!output.includes('Ready to accept connections')) {
        const [chunk] = await once(process.stdout, 'data', { signal: ready });
        output += chunk;
      }
    })(),
    processClosed.then(() => { throw new Error('The isolated redis-server exited before it was ready'); }),
  ]);

  const redis = createRedisConnection('redis://127.0.0.1:' + port);
  context.after(() => redis.close());
  await redis.connect();
  const healthUrl = await listen(createApp({ mongodb: async () => true, redis: redis.ping }), context);
  const health = await fetch(healthUrl + '/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).data.services.redis, 'CONNECTED');

  const tiers = [
    ['STRICT_VERIFY', 5, 'synthetic-user:127.0.0.1'],
    ['AUTH_TIER', 15, '127.0.0.1'],
    ['HEAVY_WRITE', 30, 'synthetic-user'],
    ['GENERAL_API', 150, 'synthetic-user'],
  ];
  const app = express();
  const userId = (request) => request.get('x-test-user');
  const ok = (_request, response) => response.sendStatus(204);
  for (const [tier] of tiers) {
    app.get('/' + tier, createRateLimiter(tier, redis.sendCommand, userId), ok);
  }
  app.get('/strict-second-worker', createRateLimiter('STRICT_VERIFY', redis.sendCommand, userId), ok);
  app.use(globalErrorHandler);
  const rateUrl = await listen(app, context);
  const options = { headers: { 'X-Test-User': 'synthetic-user' } };

  for (const [tier, maximum, identifier] of tiers) {
    for (let hit = 0; hit < maximum; hit++) {
      assert.equal((await fetch(rateUrl + '/' + tier, options)).status, 204);
    }
    const route = tier === 'STRICT_VERIFY' ? 'strict-second-worker' : tier;
    const limited = await fetch(rateUrl + '/' + route, options);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.deepEqual(await limited.json(), {
      success: false, error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Rate limit exceeded' },
    });
    const ttl = await redis.sendCommand(['TTL', `rl:${tier}:${identifier}`]);
    assert.ok(ttl > 890 && ttl <= 900);
  }
  assert.equal((await fetch(rateUrl + '/GENERAL_API')).status, 204);
  assert.equal(await redis.sendCommand(['GET', 'rl:GENERAL_API:127.0.0.1']), '1');

  process.kill();
  await processClosed;
  const outage = await fetch(healthUrl + '/api/v1/health', { signal: AbortSignal.timeout(5_000) });
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).error.code, 'SERVICE_UNAVAILABLE');
  const rateOutage = await fetch(rateUrl + '/GENERAL_API', { signal: AbortSignal.timeout(6_000) });
  assert.equal(rateOutage.status, 500);
  assert.equal((await rateOutage.json()).error.code, 'INTERNAL_SERVER_ERROR');
});

test('compiled server serves 503 at cold start and shuts down without cloud credentials', {
  timeout: 15_000,
}, async (context) => {
  const [port, unavailablePort] = await Promise.all([freePort(), freePort()]);
  const server = spawn(process.execPath, ['dist/server.js'], {
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      MONGODB_URI: `mongodb://127.0.0.1:${unavailablePort}/vivahos_test`,
      REDIS_URL: 'redis://127.0.0.1:' + unavailablePort,
    },
  });
  const stopped = once(server, 'exit');
  context.after(() => {
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL');
  });

  let response;
  const deadline = AbortSignal.timeout(5_000);
  while (!response) {
    try {
      response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, { signal: deadline });
    } catch {
      await delay(35, undefined, { signal: deadline });
    }
  }
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'SERVICE_UNAVAILABLE');
  server.kill('SIGTERM');
  assert.deepEqual(await stopped, [0, null]);
});
