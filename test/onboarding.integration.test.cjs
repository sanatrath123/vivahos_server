const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { Types } = require('mongoose');
const { createApp } = require('../dist/app');
const { createMongoConnection } = require('../dist/config/db.config');
const { createRedisConnection } = require('../dist/config/redis.config');
const { IndexedRedisSessionStore } = require('../dist/config/session.store');
const { createGoogleUserRepository } = require('../dist/models/auth.repository');
const { createWeddingRepository } = require('../dist/models/wedding.repository');
const { createAuthService } = require('../dist/services/auth.service');
const { createOnboardingService } = require('../dist/services/onboarding.service');
const { startLocalMongoReplica } = require('./support/local-mongo-replica.cjs');
const { startLocalRedis } = require('./support/local-redis.cjs');

const origin = 'http://localhost:5173';
const input = {
  brideName: 'Meera Example', groomName: 'Aarav Example', title: ' Example Wedding ',
  primaryDate: '2027-03-15T00:00:00.000Z', masterBudget: 2500000,
  adminPhone: '6000000000', hostSide: 'GROOM_SIDE',
};
const executable = process.env.VIVAHOS_TEST_MONGOD;

test('onboarding validates, commits once, repairs its session, and rolls back on insert failure', {
  skip: !executable && 'Set VIVAHOS_TEST_MONGOD to run the isolated transaction test',
  timeout: 30_000,
}, async (context) => {
  const uri = await startLocalMongoReplica(context, executable);
  const database = createMongoConnection(uri);
  await database.connect(AbortSignal.timeout(12_000));
  context.after(() => database.close());
  const db = database.connection.db;
  assert.ok(db);
  const users = db.collection('users');
  const weddings = db.collection('weddings');

  const instance = await startLocalRedis(context);
  const redis = createRedisConnection(instance.url);
  await redis.connect();
  context.after(() => redis.close());
  const store = new IndexedRedisSessionStore(redis);
  const server = createApp({ mongodb: database.ping, redis: redis.ping }, {
    frontendOrigin: origin,
    auth: {
      store, sendRedisCommand: redis.sendCommand, secret: 'synthetic-onboarding-test-secret',
      allowLocalHttp: true,
      service: createAuthService(async (idToken) => ({
        googleId: idToken, email: idToken + '@example.test', name: 'Example User', avatarUrl: null,
      }), createGoogleUserRepository(database.connection)),
    },
    onboard: createOnboardingService(createWeddingRepository(database.connection), store, origin),
  }).listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';

  async function request(path, body, cookie) {
    const headers = { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) };
    const init = body === undefined ? { headers } : {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    };
    const response = await fetch(base + path, init);
    return { status: response.status, headers: response.headers, body: await response.json() };
  }

  async function signIn(idToken) {
    const response = await request('/auth/google', { idToken });
    assert.equal(response.status, 200);
    return { cookie: response.headers.get('set-cookie').split(';')[0], userId: response.body.data.user._id };
  }

  const onboard = (body, cookie) => request('/weddings/onboarding', body, cookie);
  const unauthenticated = await onboard(input);
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.body.error.code, 'UNAUTHENTICATED');
  const { cookie, userId } = await signIn('synthetic-owner');
  const secondSession = await signIn('synthetic-owner');

  for (const [field, value] of Object.entries({
    brideName: ' ', groomName: 'x'.repeat(81), title: 'x'.repeat(151),
    primaryDate: '2027-03-15T00:00:00+05:30', masterBudget: -1, adminPhone: '5000000000', hostSide: 'UNKNOWN',
  })) {
    const response = await onboard({ ...input, [field]: value }, cookie);
    assert.equal(response.status, 400, field);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
    assert.ok(response.body.error.details.some((detail) => detail.field === field));
  }
  assert.equal(await weddings.countDocuments(), 0);

  const both = await Promise.all([onboard(input, cookie), onboard(input, secondSession.cookie)]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409]);
  const created = both.find(({ status }) => status === 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  assert.equal(created.body.message, 'Wedding workspace created successfully');
  const wedding = created.body.data.wedding;
  assert.equal(wedding.title, 'Example Wedding');
  assert.equal(wedding.primaryDate, input.primaryDate);
  assert.equal(wedding.masterBudget, input.masterBudget);
  assert.match(wedding.managerInviteToken, /^[a-f0-9]{32}$/);
  assert.equal(wedding.universalInviteUrl, origin + '/invite/' + wedding.universalInviteCode);
  assert.equal(wedding.managerInviteUrl, origin + '/join/manager/' + wedding.managerInviteToken);
  assert.equal(both.find(({ status }) => status === 409).body.error.code, 'ALREADY_EXISTS');
  assert.equal(await weddings.countDocuments(), 1);

  const owner = await users.findOne({ _id: new Types.ObjectId(userId) });
  assert.equal(owner.ownedWeddingId.toHexString(), wedding._id);
  assert.equal(owner.defaultWeddingId.toHexString(), wedding._id);
  assert.equal(owner.memberships.length, 1);
  assert.equal(owner.memberships[0].role, 'ADMIN');
  assert.equal(owner.adminProfile.phone, input.adminPhone);
  assert.equal(owner.adminProfile.subscription.planStatus, 'FREE_V1');
  const storedWedding = await weddings.findOne({ _id: owner.ownedWeddingId });
  assert.deepEqual(storedWedding.managerIds, []);
  assert.equal(storedWedding.youtubeLiveUrl, null);
  assert.equal(storedWedding.totalStorageUsedBytes, 0);
  const indexes = await weddings.indexes();
  for (const key of ['adminId', 'universalInviteCode', 'managerInviteToken']) {
    assert.ok(indexes.some((index) => index.key[key] === 1 && index.unique));
  }

  for (const activeCookie of [cookie, secondSession.cookie]) {
    const me = await request('/auth/me', undefined, activeCookie);
    const session = me.body.data.user;
    assert.equal(session.ownedWeddingId, wedding._id);
    assert.equal(session.defaultWeddingId, wedding._id);
    assert.equal(session.isAdminOnboarded, true);
    assert.equal(session.adminProfile.hostSide, input.hostSide);
    assert.deepEqual(session.memberships, [{
      weddingId: wedding._id, weddingTitle: wedding.title, role: 'ADMIN', isPhoneVerified: true, assignedCeremonyIds: [],
    }]);
  }
  assert.equal((await onboard(input, cookie)).status, 409);
  await redis.sendCommand(['SET', 'rl:GENERAL_API:' + userId, '150', 'EX', '900']);
  const rateLimited = await onboard(input, cookie);
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.body.error.code, 'RATE_LIMIT_EXCEEDED');

  const recover = await signIn('synthetic-repair');
  const updateUser = store.updateUser.bind(store);
  let fail = true;
  context.mock.method(store, 'updateUser', (...args) => {
    if (fail) {
      fail = false;
      throw new Error('Synthetic Redis update failure');
    }
    return updateUser(...args);
  });
  assert.equal((await onboard(input, recover.cookie)).status, 500);
  assert.equal(await weddings.countDocuments({ adminId: new Types.ObjectId(recover.userId) }), 1);
  assert.equal((await request('/auth/me', undefined, recover.cookie)).body.data.user.ownedWeddingId, null);
  assert.equal((await onboard(input, recover.cookie)).status, 409);
  assert.equal((await request('/auth/me', undefined, recover.cookie)).body.data.user.isAdminOnboarded, true);

  const conflict = await signIn('synthetic-conflict');
  const conflictingId = new Types.ObjectId(conflict.userId);
  await weddings.insertOne({ adminId: conflictingId, universalInviteCode: 'synthetic-conflict-code', managerInviteToken: 'synthetic-conflict-token' });
  assert.equal((await onboard(input, conflict.cookie)).status, 409);
  const rolledBack = await users.findOne({ _id: conflictingId });
  assert.equal(rolledBack.ownedWeddingId, null);
  assert.deepEqual(rolledBack.memberships, []);
  assert.equal(rolledBack.adminProfile, null);
});
