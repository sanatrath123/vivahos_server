const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const { createApp } = require('../dist/app');
const { loadEnvironment } = require('../dist/config/env.config');
const { globalErrorHandler } = require('../dist/middlewares/error.middleware');

const ready = async () => true;
const localOrigin = 'http://127.0.0.1:5173';
const unavailable = {
  success: false,
  error: { code: 'SERVICE_UNAVAILABLE', message: 'VivahOS API dependencies are unavailable' },
};
const testEnvironment = {
  NODE_ENV: 'test',
  PORT: '3000',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/vivahos_test',
  REDIS_URL: 'redis://127.0.0.1:6379',
  FRONTEND_ORIGIN: localOrigin,
  GOOGLE_CLIENT_ID: 'synthetic.apps.googleusercontent.com',
  SESSION_SECRET: 'synthetic-value-for-isolated-tests-only',
};

async function listen(app, context) {
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

test('environment validates both dependency URLs and production browser origin', () => {
  assert.equal(loadEnvironment(testEnvironment).PORT, 3000);
  assert.equal(loadEnvironment({
    ...testEnvironment,
    MONGODB_URI: 'mongodb+srv://cluster.example.invalid/vivahos',
    REDIS_URL: 'rediss://127.0.0.1:6380/0',
  }).REDIS_URL, 'rediss://127.0.0.1:6380/0');
  assert.throws(() => loadEnvironment({ ...testEnvironment, MONGODB_URI: '', REDIS_URL: '' }),
    { message: 'Invalid server environment: MONGODB_URI, REDIS_URL' });
  assert.throws(() => loadEnvironment({
    ...testEnvironment,
    MONGODB_URI: 'https://secret@example.invalid',
    REDIS_URL: 'redis://',
  }), { message: 'Invalid server environment: MONGODB_URI, REDIS_URL' });
  assert.throws(() => loadEnvironment({ ...testEnvironment, NODE_ENV: 'production', SESSION_COOKIE_DOMAIN: '.example.test' }),
    { message: 'Invalid server environment: FRONTEND_ORIGIN, SESSION_COOKIE_DOMAIN' });
  assert.throws(() => loadEnvironment({
    ...testEnvironment, NODE_ENV: 'production', FRONTEND_ORIGIN: 'http://app.example.test', SESSION_COOKIE_DOMAIN: '.example.test',
  }),
    { message: 'Invalid server environment: FRONTEND_ORIGIN' });
  assert.equal(loadEnvironment({ ...testEnvironment, FRONTEND_ORIGIN: '' }).FRONTEND_ORIGIN, undefined);
  assert.equal(loadEnvironment({
    ...testEnvironment, NODE_ENV: 'development',
    FRONTEND_ORIGIN: 'http://localhost:5173', SESSION_COOKIE_DOMAIN: '.example.test',
  }).FRONTEND_ORIGIN, 'http://localhost:5173');
});

test('public health uses the exact 200 shape and accepts no session', async (context) => {
  const url = await listen(createApp({ mongodb: ready, redis: ready }), context);
  const response = await fetch(url + '/api/v1/health');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.has('ratelimit'), false);
  assert.equal(response.headers.has('set-cookie'), false);
  assert.match(response.headers.get('content-type'), /^application\/json\b/);
  const body = await response.json();
  assert.ok(Number.isInteger(body.data.uptimeSeconds) && body.data.uptimeSeconds >= 0);
  assert.equal(new Date(body.data.timestampUtc).toISOString(), body.data.timestampUtc);
  assert.deepEqual(body, {
    success: true,
    message: 'VivahOS API is healthy',
    data: {
      status: 'OK',
      uptimeSeconds: body.data.uptimeSeconds,
      timestampUtc: body.data.timestampUtc,
      services: { mongodb: 'CONNECTED', redis: 'CONNECTED' },
    },
  });
});

test('health returns the approved 503 for either outage and recovers', async (context) => {
  let mongoReady = false;
  let redisReady = true;
  const url = await listen(createApp({
    mongodb: async () => mongoReady,
    redis: async () => {
      if (!redisReady) throw new Error('synthetic secret');
      return true;
    },
  }), context);

  for (const [mongo, redis] of [[false, true], [true, false], [false, false]]) {
    mongoReady = mongo;
    redisReady = redis;
    const response = await fetch(url + '/api/v1/health');
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), unavailable);
  }

  mongoReady = true;
  redisReady = true;
  const response = await fetch(url + '/api/v1/health');
  assert.equal(response.status, 200);
  await response.json();
});

test('Helmet and credentialed CORS restrict access to the configured browser origin', async (context) => {
  const url = await listen(createApp({ mongodb: ready, redis: ready }, { frontendOrigin: localOrigin }), context);
  const health = url + '/api/v1/health';
  const allowed = await fetch(health, { headers: { Origin: localOrigin } });
  assert.equal(allowed.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(allowed.headers.has('strict-transport-security'));
  assert.ok(allowed.headers.has('x-frame-options'));
  assert.equal(allowed.headers.get('access-control-allow-origin'), localOrigin);
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
  await allowed.json();

  const denied = await fetch(health, { headers: { Origin: 'https://disallowed.example' } });
  assert.equal(denied.headers.has('access-control-allow-origin'), false);
  assert.equal(denied.headers.has('access-control-allow-credentials'), false);
  assert.match(denied.headers.get('vary'), /\bOrigin\b/);
  await denied.json();

  const preflight = await fetch(health, {
    method: 'OPTIONS',
    headers: { Origin: localOrigin, 'Access-Control-Request-Method': 'GET' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), localOrigin);
});

test('malformed and oversized JSON use the validation envelope and absent routes use 404', async (context) => {
  const url = await listen(createApp({ mongodb: ready, redis: ready }), context);
  for (const body of ['{', JSON.stringify({ oversize: 'x'.repeat(2 * 1024 * 1024) })]) {
    const response = await fetch(url + '/api/v1/unimplemented', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request payload' },
    });
  }

  const missing = await fetch(url + '/api/v1/unimplemented');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), {
    success: false, error: { code: 'RESOURCE_NOT_FOUND', message: 'Resource not found' },
  });
});

test('unexpected server errors use a sanitized 500', async (context) => {
  const app = express();
  app.get('/', async () => { throw new Error('synthetic secret'); });
  app.use(globalErrorHandler);
  const url = await listen(app, context);
  const response = await fetch(url);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), {
    success: false, error: { code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' },
  });
});
