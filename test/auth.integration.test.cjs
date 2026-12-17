const assert = require('node:assert/strict');
const { once } = require('node:events');
const { request: httpRequest } = require('node:http');
const { test } = require('node:test');
const { createApp } = require('../dist/app');
const { createRedisConnection } = require('../dist/config/redis.config');
const { IndexedRedisSessionStore, SESSION_TTL_SECONDS } = require('../dist/config/session.store');
const { createAuthService } = require('../dist/services/auth.service');
const { requireWeddingRole } = require('../dist/middlewares/auth.middleware');
const { AppError } = require('../dist/utils/AppError.util');
const { startLocalRedis } = require('./support/local-redis.cjs');

const frontendOrigin = 'https://app.example.test';
const identity = { googleId: 'synthetic-google-subject', email: 'user@example.test', name: 'Example User', avatarUrl: null };
const weddingId = '673b2000a1b2c3d4e5f60010';
const user = {
  userId: '673b1000a1b2c3d4e5f60001',
  email: identity.email,
  name: identity.name,
  avatarUrl: null,
  ownedWeddingId: weddingId,
  defaultWeddingId: weddingId,
  isOnboarded: true,
  activeWeddingId: weddingId,
  activeRole: 'ADMIN',
  assignedCeremonyIds: [],
  isPhoneVerified: true,
  memberships: [
    { weddingId, weddingTitle: 'Synthetic Wedding', role: 'ADMIN', guestId: null, isPhoneVerified: true, assignedCeremonyIds: [] },
  ],
  adminProfile: {
    phone: '6000000000',
    hostSide: 'JOINT',
    isOnboarded: true,
    subscription: { planStatus: 'FREE_V1', amountPaid: 0, paidAt: null, transactionId: null },
  },
};

async function setup(context, { allowLocalHttp = false, configuredOrigin = frontendOrigin, trustProxy = true } = {}) {
  const { url, stop } = await startLocalRedis(context);
  const redis = createRedisConnection(url);
  context.after(() => redis.close());
  await redis.connect();
  const store = new IndexedRedisSessionStore(redis);
  let verifications = 0;
  let databaseWrites = 0;
  const service = createAuthService(
    async (token) => {
      verifications++;
      if (token !== 'synthetic-valid-token') throw new AppError('UNAUTHENTICATED');
      return identity;
    },
    async (verified) => {
      assert.deepEqual(verified, identity);
      databaseWrites++;
      return user;
    },
  );
  const server = createApp({ mongodb: async () => true, redis: async () => true }, {
    trustProxy,
    frontendOrigin: configuredOrigin,
    auth: {
      store, service, sendRedisCommand: redis.sendCommand,
      secret: 'synthetic-signing-secret-for-controlled-tests', cookieDomain: '.example.test', allowLocalHttp,
    },
  }).listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  // Emulates the trusted HTTPS reverse-proxy hop for this loopback-only fixture.
  const options = (headers) => ({ 'X-Forwarded-Proto': 'https', ...headers });
  return {
    base, stop, store, redis, stats: () => ({ verifications, databaseWrites }),
    get: (path, headers) => fetch(base + path, { headers: options(headers) }),
    post: (path, body, headers) => fetch(base + path, {
      method: 'POST', headers: options({ 'Content-Type': 'application/json', ...headers }),
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  };
}

function sessionCookie(response) {
  const value = response.headers.get('set-cookie');
  assert.match(value, /^vivahos\.sid=/);
  for (const attribute of [/; HttpOnly/i, /; Secure/i, /; SameSite=Lax/i, /; Domain=\.example\.test/i, /; Path=\//i]) {
    assert.match(value, attribute);
  }
  const cookie = value.split(';')[0];
  const signed = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  assert.match(signed, /^s:[^.]+\.[^.]+$/);
  return { cookie, sid: signed.slice(2).split('.')[0] };
}

test('sign-in, hydrate, rotate, and logout with Redis-backed rolling sessions', { timeout: 15_000 }, async (context) => {
  const { get, post, store, redis, stats } = await setup(context);
  const body = { idToken: 'synthetic-valid-token' };
  const login = await post('/auth/google', body, { Origin: frontendOrigin });
  assert.equal(login.status, 200);
  const first = sessionCookie(login);
  const signIn = await login.json();
  assert.equal(signIn.message, 'Authenticated successfully');
  assert.equal(signIn.data.user._id, user.userId);
  assert.equal('adminProfile' in signIn.data.user, false);
  assert.equal('guestId' in signIn.data.user.memberships[0], false);
  assert.deepEqual(stats(), { verifications: 1, databaseWrites: 1 });

  const index = `user_sessions:${user.userId}`;
  const firstKey = `sess:${first.sid}`;
  assert.deepEqual(await redis.sendCommand(['SMEMBERS', index]), [firstKey]);
  await redis.sendCommand(['EXPIRE', firstKey, '10']);
  await redis.sendCommand(['EXPIRE', index, '10']);
  const me = await get('/auth/me', { Cookie: first.cookie, Origin: frontendOrigin });
  assert.equal(me.status, 200);
  assert.equal(me.headers.get('cache-control'), 'no-store');
  assert.equal(sessionCookie(me).cookie, first.cookie);
  assert.deepEqual((await me.json()).data.user.adminProfile, user.adminProfile);
  for (const key of [index, firstKey]) {
    assert.ok(await redis.sendCommand(['TTL', key]) >= SESSION_TTL_SECONDS - 1);
  }
  assert.equal(await redis.sendCommand(['GET', `rl:GENERAL_API:${user.userId}`]), '1');

  const rotated = await post('/auth/google', body, { Cookie: first.cookie, Origin: frontendOrigin });
  assert.equal(rotated.status, 200);
  const second = sessionCookie(rotated);
  await rotated.json();
  const secondKey = `sess:${second.sid}`;
  assert.notEqual(first.sid, second.sid);
  assert.equal(await redis.sendCommand(['EXISTS', firstKey]), 0);
  assert.deepEqual(await redis.sendCommand(['SMEMBERS', index]), [secondKey]);

  const stale = await store.get(second.sid);
  const logout = await post('/auth/logout', undefined, { Cookie: second.cookie, Origin: frontendOrigin });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /vivahos\.sid=; Domain=\.example\.test; Path=\/; Expires=Thu, 01 Jan 1970/);
  assert.deepEqual(await logout.json(), { success: true, message: 'Logged out successfully', data: null });
  assert.equal(await redis.sendCommand(['EXISTS', secondKey]), 0);
  assert.deepEqual(await redis.sendCommand(['SMEMBERS', index]), []);
  await store.touch(second.sid, stale);
  await assert.rejects(store.set(second.sid, stale), { code: 'UNAUTHENTICATED' });
  assert.equal(await redis.sendCommand(['EXISTS', secondKey]), 0);
  const replay = await get('/auth/me', { Cookie: second.cookie });
  assert.equal(replay.status, 401);
  assert.equal((await replay.json()).error.code, 'UNAUTHENTICATED');
});

test('invalid requests, tampered cookies, origin restrictions, and IP/user throttles', { timeout: 15_000 }, async (context) => {
  const { get, post, redis, stats, stop } = await setup(context);
  const invalid = await post('/auth/google', {});
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');
  const rejected = await post('/auth/google', { idToken: 'invalid' });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.has('set-cookie'), false);
  await rejected.json();
  const wrongOrigin = await post('/auth/google', { idToken: 'synthetic-valid-token' }, { Origin: 'https://other.example.test' });
  assert.equal(wrongOrigin.status, 400);
  await wrongOrigin.json();
  assert.deepEqual(stats(), { verifications: 1, databaseWrites: 0 });

  for (let attempt = 3; attempt < 15; attempt++) {
    const response = await post('/auth/google', { idToken: 'invalid' });
    assert.equal(response.status, 401);
    await response.json();
  }
  const limited = await post('/auth/google', { idToken: 'synthetic-valid-token' });
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, 'RATE_LIMIT_EXCEEDED');
  assert.deepEqual(stats(), { verifications: 13, databaseWrites: 0 });

  const nextIP = { 'X-Forwarded-For': '192.0.2.15' };
  const login = await post('/auth/google', { idToken: 'synthetic-valid-token' }, nextIP);
  assert.equal(login.status, 200);
  const { cookie } = sessionCookie(login);
  await login.json();
  const tampered = await get('/auth/me', { Cookie: cookie + 'tampered', ...nextIP });
  assert.equal(tampered.status, 401);
  await tampered.json();
  assert.equal(await redis.sendCommand(['GET', 'rl:GENERAL_API:192.0.2.15']), '1');

  const wrongOriginLogout = await post('/auth/logout', undefined, { Cookie: cookie, ...nextIP, Origin: 'https://other.example.test' });
  assert.equal(wrongOriginLogout.status, 400);
  await wrongOriginLogout.json();
  const key = `rl:GENERAL_API:${user.userId}`;
  await redis.sendCommand(['SET', key, '149', 'EX', '900']);
  const me = await get('/auth/me', { Cookie: cookie, ...nextIP });
  assert.equal(me.status, 200);
  await me.json();
  const limitedLogout = await post('/auth/logout', undefined, { Cookie: cookie });
  assert.equal(limitedLogout.status, 429);
  assert.equal((await limitedLogout.json()).error.code, 'RATE_LIMIT_EXCEEDED');

  await stop();
  const health = await get('/health', { Cookie: cookie });
  assert.equal(health.status, 200);
  assert.equal(health.headers.has('ratelimit'), false);
  assert.equal(health.headers.has('set-cookie'), false);
  await health.json();
  const outage = await get('/auth/me', { Cookie: cookie });
  assert.equal(outage.status, 500);
  assert.equal((await outage.json()).error.code, 'INTERNAL_SERVER_ERROR');
});

test('failed session persistence never issues a cookie', { timeout: 15_000 }, async (context) => {
  const { post, redis, store, stats } = await setup(context);
  const payload = { idToken: 'synthetic-valid-token' };
  const insecure = await post('/auth/google', payload, { 'X-Forwarded-Proto': 'http' });
  assert.equal(insecure.status, 400);
  assert.equal(insecure.headers.has('set-cookie'), false);
  await insecure.json();
  assert.deepEqual(stats(), { verifications: 0, databaseWrites: 0 });

  context.mock.method(store, 'set', (_sid, _session, callback) => callback(new Error('synthetic outage')));
  const failed = await post('/auth/google', payload);
  assert.equal(failed.status, 500);
  assert.equal(failed.headers.has('set-cookie'), false);
  assert.equal((await failed.json()).error.code, 'INTERNAL_SERVER_ERROR');
  assert.deepEqual(await redis.sendCommand(['SMEMBERS', `user_sessions:${user.userId}`]), []);
});

test('development localhost exchanges, rolls, and clears only a host-only HTTP session', {
  timeout: 15_000,
}, async (context) => {
  const origin = 'http://localhost:5173';
  const { base, get, post, redis, stats } = await setup(context, { allowLocalHttp: true, configuredOrigin: origin });
  const local = { Origin: origin, 'X-Forwarded-Proto': 'http', Host: 'localhost:3000' };
  const credentials = { idToken: 'synthetic-valid-token' };
  for (const headers of [{ ...local, Origin: '' }, { ...local, Host: 'example.test' }]) {
    // Fetch normalizes the Host header. Send the exact headers on the wire.
    const denied = await new Promise((resolve, reject) => {
      const request = httpRequest(base + '/auth/google', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      }, (response) => {
        response.resume();
        response.once('end', () => resolve(response));
        response.once('error', reject);
      });
      request.once('error', reject);
      request.end(JSON.stringify(credentials));
    });
    assert.equal(denied.statusCode, 400);
    assert.equal(denied.headers['set-cookie'], undefined);
  }
  assert.equal(stats().verifications, 0);

  const login = await post('/auth/google', credentials, local);
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('access-control-allow-origin'), origin);
  assert.equal(login.headers.get('access-control-allow-credentials'), 'true');
  await login.json();
  const header = login.headers.get('set-cookie');
  assert.match(header, /; HttpOnly; SameSite=Lax/i);
  assert.doesNotMatch(header, /; Secure\b|; Domain=/i);
  const cookie = header.split(';')[0];
  const sid = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).slice(2).split('.')[0];
  await redis.sendCommand(['EXPIRE', 'sess:' + sid, '10']);

  const unauthorizedRequests = [
    { ...local, Cookie: cookie, Origin: '' },
    { ...local, Cookie: cookie, 'X-Forwarded-Proto': 'https' },
  ];
  for (const headers of unauthorizedRequests) {
    const denied = await get('/auth/me', headers);
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.has('set-cookie'), false);
    await denied.json();
  }

  const me = await get('/auth/me', { ...local, Cookie: cookie });
  assert.equal(me.status, 200);
  const rolled = me.headers.get('set-cookie');
  assert.equal(rolled.split(';')[0], cookie);
  assert.doesNotMatch(rolled, /; Secure\b|; Domain=/i);
  await me.json();
  assert.ok(await redis.sendCommand(['TTL', 'sess:' + sid]) >= SESSION_TTL_SECONDS - 1);

  const logout = await post('/auth/logout', undefined, { ...local, Cookie: cookie });
  assert.equal(logout.status, 200);
  const cleared = logout.headers.get('set-cookie');
  assert.match(cleared, /vivahos\.sid=; Path=\/; Expires=Thu, 01 Jan 1970/);
  assert.doesNotMatch(cleared, /; Secure\b|; Domain=/i);
  await logout.json();
  assert.equal(await redis.sendCommand(['EXISTS', 'sess:' + sid]), 0);
  const after = await get('/auth/me', { ...local, Cookie: cookie });
  assert.equal(after.status, 401);
  await after.json();
});

test('localhost origin alone cannot enable HTTP cookies outside development', { timeout: 15_000 }, async (context) => {
  const origin = 'http://localhost:5173';
  const { post, stats } = await setup(context, { configuredOrigin: origin });
  const response = await post('/auth/google', { idToken: 'synthetic-valid-token' }, {
    Origin: origin, 'X-Forwarded-Proto': 'http', Host: 'localhost:3000',
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.has('set-cookie'), false);
  await response.json();
  assert.equal(stats().verifications, 0);
});

test('verified localhost sign-in rotates a leftover HTTPS cookie without authenticating it over HTTP', {
  timeout: 15_000,
}, async (context) => {
  const origin = 'http://localhost:5173';
  const { get, post, redis } = await setup(context, { allowLocalHttp: true, configuredOrigin: origin });
  const credentials = { idToken: 'synthetic-valid-token' };
  const https = await post('/auth/google', credentials, { Origin: origin });
  assert.equal(https.status, 200);
  const old = sessionCookie(https);
  await https.json();

  const local = { Origin: origin, 'X-Forwarded-Proto': 'http', Cookie: old.cookie };
  const denied = await get('/auth/me', local);
  assert.equal(denied.status, 401);
  await denied.json();

  const login = await post('/auth/google', credentials, local);
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.doesNotMatch(cookie, /; Secure\b|; Domain=/i);
  assert.equal(await redis.sendCommand(['EXISTS', 'sess:' + old.sid]), 0);
  await login.json();
  const me = await get('/auth/me', { ...local, Cookie: cookie.split(';')[0] });
  assert.equal(me.status, 200);
  await me.json();
});

test('wedding guard denies cross-wedding, wrong roles, and unverified guests', () => {
  const check = (role, session, id) => {
    let result;
    requireWeddingRole([role])({ session: { user: session }, params: { weddingId: id } }, { locals: {} }, (error) => { result = error; });
    return result?.code;
  };
  assert.equal(check('ADMIN', user, weddingId), undefined);
  assert.equal(check('ADMIN', user, '673b2000a1b2c3d4e5f60011'), 'FORBIDDEN_ROLE');
  assert.equal(check('MANAGER', user, weddingId), 'FORBIDDEN_ROLE');
  assert.equal(check('GUEST', {
    ...user, memberships: [{ ...user.memberships[0], role: 'GUEST', isPhoneVerified: false }],
  }, weddingId), 'FORBIDDEN_ROLE');
  assert.equal(check('ADMIN', undefined, weddingId), 'UNAUTHENTICATED');
});
