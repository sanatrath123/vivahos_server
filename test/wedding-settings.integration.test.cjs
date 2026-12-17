const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { Types } = require('mongoose');
const { createApp } = require('../dist/app');
const { createMongoConnection } = require('../dist/config/db.config');
const { createRedisConnection } = require('../dist/config/redis.config');
const { IndexedRedisSessionStore } = require('../dist/config/session.store');
const { createWeddingSettingsRepository } = require('../dist/models/wedding-settings.repository');
const { createAuthService } = require('../dist/services/auth.service');
const { createWeddingSettingsService } = require('../dist/services/wedding-settings.service');
const { startLocalMongoReplica } = require('./support/local-mongo-replica.cjs');
const { startLocalRedis } = require('./support/local-redis.cjs');

const mongod = process.env.VIVAHOS_TEST_MONGOD;
const origin = 'http://localhost:5173';
const privateFields = ['masterBudget', 'managerInviteToken', 'managerInviteUrl', 'totalStorageUsedBytes'];

test('wedding settings enforce tenant roles, persist partial edits, and invalidate the scoped cache', {
  skip: !mongod && 'Set VIVAHOS_TEST_MONGOD for the isolated integration test', timeout: 30_000,
}, async (context) => {
  const database = createMongoConnection(await startLocalMongoReplica(context, mongod));
  context.after(() => database.close());
  await database.connect(AbortSignal.timeout(12_000));
  const weddings = database.connection.db.collection('weddings');
  const adminId = new Types.ObjectId();
  const otherAdmin = new Types.ObjectId();
  const weddingId = new Types.ObjectId();
  const otherWedding = new Types.ObjectId();
  const missingWedding = new Types.ObjectId();
  const managerInviteToken = '00112233445566778899aabbccddeeff';
  await weddings.insertMany([
    {
      _id: weddingId, adminId, title: 'Sample Wedding', brideName: 'Sample Bride', groomName: 'Sample Groom',
      primaryDate: new Date('2027-03-15T00:00:00.000Z'), universalInviteCode: 'sample-wedding',
      youtubeLiveUrl: 'https://www.youtube.com/live/abcdefghijk', masterBudget: 220000,
      managerInviteToken, totalStorageUsedBytes: 1234,
    },
    {
      _id: otherWedding, adminId: otherAdmin, title: 'Unrelated Wedding', brideName: 'Other Bride', groomName: 'Other Groom',
      primaryDate: new Date('2027-04-15T00:00:00.000Z'), universalInviteCode: 'other-wedding',
      youtubeLiveUrl: null, masterBudget: 540, managerInviteToken: 'ffeeddccbbaa99887766554433221100',
      totalStorageUsedBytes: 1,
    },
  ]);

  const redis = createRedisConnection((await startLocalRedis(context)).url);
  context.after(() => redis.close());
  await redis.connect();
  const store = new IndexedRedisSessionStore(redis);
  const member = (id, role, isPhoneVerified = true) => ({
    weddingId: id.toHexString(), weddingTitle: 'Synthetic', role, isPhoneVerified,
    guestId: null, assignedCeremonyIds: [],
  });
  const people = {
    admin: { userId: adminId.toHexString(), memberships: [member(weddingId, 'ADMIN')] },
    manager: { userId: new Types.ObjectId().toHexString(), memberships: [member(weddingId, 'MANAGER')] },
    guest: { userId: new Types.ObjectId().toHexString(), memberships: [member(weddingId, 'GUEST')] },
    unverified: { userId: new Types.ObjectId().toHexString(), memberships: [member(weddingId, 'GUEST', false)] },
    other: { userId: otherAdmin.toHexString(), memberships: [member(otherWedding, 'ADMIN')] },
    stale: { userId: new Types.ObjectId().toHexString(), memberships: [member(missingWedding, 'MANAGER')] },
    wrongOwner: { userId: new Types.ObjectId().toHexString(), memberships: [member(weddingId, 'ADMIN')] },
  };
  const auth = createAuthService(async (idToken) => ({
    googleId: idToken, email: idToken + '@example.test', name: 'Synthetic User', avatarUrl: null,
  }), async ({ googleId, email, name, avatarUrl }) => ({
    email, name, avatarUrl, ownedWeddingId: null, defaultWeddingId: null, adminProfile: null,
    activeWeddingId: null, activeRole: null, assignedCeremonyIds: [],
    isPhoneVerified: false, isOnboarded: false, ...people[googleId],
  }));
  let failInvalidation = false;
  const app = createApp({ mongodb: database.ping, redis: redis.ping }, {
    frontendOrigin: origin,
    auth: { store, service: auth, secret: 'synthetic-wedding-settings-test-only', allowLocalHttp: true,
      sendRedisCommand: redis.sendCommand },
    weddingSettings: createWeddingSettingsService(createWeddingSettingsRepository(database.connection), (id) => {
      if (failInvalidation) throw new Error('Synthetic Redis invalidation failure');
      return redis.sendCommand(['DEL', `cache:wedding:${id}:ceremonies`]);
    }, origin),
  });
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function request(method, path, cookie, body) {
    const headers = { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  const cookies = {};
  for (const id of Object.keys(people)) {
    const result = await request('POST', '/auth/google', undefined, { idToken: id });
    assert.equal(result.status, 200);
    cookies[id] = result.headers.get('set-cookie').split(';')[0];
  }

  const path = '/weddings/' + weddingId.toHexString();
  const get = (role, url = path) => request('GET', url, cookies[role]);
  const patch = (role, body, url = path) => request('PATCH', url, cookies[role], body);
  const admin = await get('admin', '/weddings/' + weddingId.toHexString().toUpperCase());
  assert.equal(admin.status, 200);
  assert.equal(admin.headers.get('cache-control'), 'no-store');
  assert.deepEqual(admin.body, {
    success: true, message: 'Wedding details fetched',
    data: {
      _id: weddingId.toHexString(), title: 'Sample Wedding', brideName: 'Sample Bride', groomName: 'Sample Groom',
      primaryDate: '2027-03-15T00:00:00.000Z', universalInviteCode: 'sample-wedding',
      universalInviteUrl: origin + '/invite/sample-wedding', youtubeLiveUrl: 'https://www.youtube.com/live/abcdefghijk',
      youtubeEmbedUrl: 'https://www.youtube.com/embed/abcdefghijk', masterBudget: 220000, managerInviteToken,
      managerInviteUrl: origin + '/join/manager/' + managerInviteToken, totalStorageUsedBytes: 1234, myRole: 'ADMIN',
    },
  });
  for (const role of ['manager', 'guest']) {
    const response = await get(role);
    assert.equal(response.status, 200);
    const expected = { ...admin.body.data, myRole: role.toUpperCase() };
    for (const field of privateFields) delete expected[field];
    assert.deepEqual(response.body.data, expected);
    const rejected = await patch(role, { title: 'Denied' });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.body.error.code, 'FORBIDDEN_ROLE');
  }
  for (const role of ['unverified', 'other']) {
    assert.equal((await get(role)).status, 403);
    assert.equal((await patch(role, { title: 'Denied' })).status, 403);
  }
  assert.equal((await get(undefined)).status, 401);
  assert.equal((await patch(undefined, { title: 'Denied' })).status, 401);
  assert.equal((await get('admin', '/weddings/not-an-id')).status, 400);
  assert.equal((await get('stale', '/weddings/' + missingWedding)).status, 404);
  assert.equal((await patch('wrongOwner', { title: 'Denied' })).status, 404);
  const nullVideo = (await get('other', '/weddings/' + otherWedding)).body.data;
  assert.equal(nullVideo.youtubeLiveUrl, null);
  assert.equal(nullVideo.youtubeEmbedUrl, null);

  const ownKey = `cache:wedding:${weddingId}:ceremonies`;
  const otherKey = `cache:wedding:${otherWedding}:ceremonies`;
  await redis.sendCommand(['SET', ownKey, 'stale-synthetic-cache']);
  await redis.sendCommand(['SET', otherKey, 'unrelated-synthetic-cache']);
  for (const body of [{}, { managerInviteToken: 'blocked' }, { masterBudget: -1 }, { primaryDate: '2027-05-15T00:00:00+05:30' }]) {
    const invalid = await patch('admin', body);
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal(await redis.sendCommand(['EXISTS', ownKey]), 1);
  assert.equal((await weddings.findOne({ _id: weddingId })).title, 'Sample Wedding');

  const updated = await patch('admin', { title: ' Revised Wedding ', masterBudget: 0, managerInviteToken: 'ignored' });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body, {
    success: true, message: 'Wedding settings updated',
    data: { ...admin.body.data, title: 'Revised Wedding', masterBudget: 0 },
  });
  assert.equal(await redis.sendCommand(['EXISTS', ownKey]), 0);
  assert.equal(await redis.sendCommand(['GET', otherKey]), 'unrelated-synthetic-cache');
  const parallel = await Promise.all([
    patch('admin', { brideName: 'Revised Bride', primaryDate: '2027-05-15T00:00:00.000Z' }),
    patch('admin', { groomName: 'Revised Groom' }),
  ]);
  assert.deepEqual(parallel.map((item) => item.status), [200, 200]);
  const row = await weddings.findOne({ _id: weddingId });
  assert.equal(row.title, 'Revised Wedding');
  assert.equal(row.masterBudget, 0);
  assert.equal(row.brideName, 'Revised Bride');
  assert.equal(row.groomName, 'Revised Groom');
  assert.equal(row.primaryDate.toISOString(), '2027-05-15T00:00:00.000Z');
  assert.equal(row.managerInviteToken, managerInviteToken);

  await redis.sendCommand(['SET', ownKey, 'stale-synthetic-cache']);
  const logged = context.mock.method(console, 'error', () => {});
  failInvalidation = true;
  const recovered = await patch('admin', { title: 'Saved during cache outage' });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.data.title, 'Saved during cache outage');
  assert.equal((await get('manager')).body.data.title, 'Saved during cache outage');
  assert.ok(logged.mock.calls.some((call) => call.arguments[0] === 'Wedding settings saved but ceremony cache invalidation failed'));
  logged.mock.restore();
  assert.equal(await redis.sendCommand(['EXISTS', ownKey]), 1);
  failInvalidation = false;
  assert.equal((await patch('admin', { title: 'Saved during cache outage' })).status, 200);
  assert.equal(await redis.sendCommand(['EXISTS', ownKey]), 0);
});
