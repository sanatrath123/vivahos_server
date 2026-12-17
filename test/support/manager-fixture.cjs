const { once } = require('node:events');
const { Types } = require('mongoose');
const { createApp } = require('../../dist/app');
const { createMongoConnection } = require('../../dist/config/db.config');
const { createRedisConnection } = require('../../dist/config/redis.config');
const { IndexedRedisSessionStore } = require('../../dist/config/session.store');
const { createGoogleUserRepository } = require('../../dist/models/auth.repository');
const { createManagerInviteRepository } = require('../../dist/models/manager-invite.repository');
const { createWeddingSettingsRepository } = require('../../dist/models/wedding-settings.repository');
const { createWeddingSettingsService } = require('../../dist/services/wedding-settings.service');
const { createAuthService } = require('../../dist/services/auth.service');
const { createManagerInviteService } = require('../../dist/services/manager-invite.service');
const { startLocalMongoReplica } = require('./local-mongo-replica.cjs');
const { startLocalRedis } = require('./local-redis.cjs');

const origin = 'http://localhost:5173';
const token = '00112233445566778899aabbccddeeff';
const secondToken = 'ffeeddccbbaa99887766554433221100';

async function managerFixture(context, options = () => ({})) {
  const mongo = createMongoConnection(await startLocalMongoReplica(context, process.env.VIVAHOS_TEST_MONGOD));
  context.after(() => mongo.close());
  await mongo.connect(AbortSignal.timeout(12_000));
  const db = mongo.connection.db;
  const users = db.collection('users');
  const weddings = db.collection('weddings');
  const ceremonies = db.collection('ceremonies');
  const redis = createRedisConnection((await startLocalRedis(context)).url);
  context.after(() => redis.close());
  await redis.connect();
  const store = new IndexedRedisSessionStore(redis);
  const ownerId = new Types.ObjectId();
  const otherAdminId = new Types.ObjectId();
  const weddingId = new Types.ObjectId();
  const otherWeddingId = new Types.ObjectId();
  const managerId = new Types.ObjectId();
  const guestId = new Types.ObjectId();
  const member = (id, role) => ({ weddingId: id, role, guestId: null, isPhoneVerified: true, joinedAt: new Date() });
  function user(_id, googleId, memberships, ownedWeddingId = null) {
    return { _id, googleId, name: googleId, email: googleId + '@example.test', avatarUrl: null,
      ownedWeddingId, defaultWeddingId: ownedWeddingId, memberships, adminProfile: null };
  }
  await users.insertMany([
    user(ownerId, 'synthetic-owner', [member(weddingId, 'ADMIN')], weddingId),
    user(otherAdminId, 'synthetic-other-admin', [member(otherWeddingId, 'ADMIN')], otherWeddingId),
    user(managerId, 'synthetic-manager', [member(otherWeddingId, 'MANAGER')]),
    user(guestId, 'synthetic-guest', [member(weddingId, 'GUEST')]),
  ]);
  const wedding = {
    title: 'Synthetic Wedding', brideName: 'Synthetic Bride', groomName: 'Synthetic Groom', masterBudget: 42,
    primaryDate: new Date('2027-01-12T00:00:00.000Z'), totalStorageUsedBytes: 12,
  };
  await weddings.insertMany([
    { ...wedding, _id: weddingId, adminId: ownerId, managerIds: [], managerInviteToken: token, universalInviteCode: 'synthetic-wedding' },
    { ...wedding, _id: otherWeddingId, adminId: otherAdminId, managerIds: [managerId], managerInviteToken: secondToken,
      universalInviteCode: 'other-synthetic-wedding' },
  ]);
  const verify = async (idToken) => ({ googleId: idToken, email: idToken + '@example.test', name: idToken, avatarUrl: null });
  const save = createGoogleUserRepository(mongo.connection);
  const app = createApp({ mongodb: mongo.ping, redis: redis.ping }, {
    frontendOrigin: origin,
    weddingSettings: createWeddingSettingsService(createWeddingSettingsRepository(mongo.connection),
      (id) => redis.sendCommand(['DEL', 'cache:wedding:' + id + ':ceremonies']), origin),
    managerInvite: createManagerInviteService(createManagerInviteRepository(mongo.connection), store),
    auth: { store, secret: 'synthetic-manager-fixture-only-secret', service: createAuthService(verify, save),
      sendRedisCommand: redis.sendCommand, allowLocalHttp: true },
    ...options({ mongo, redis, store, verify, save }),
  });
  const server = app.listen(0, '127.0.0.1');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/api/v1';
  async function request(method, path, cookie, body, extraHeaders = {}) {
    const headers = { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(baseUrl + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  async function login(idToken) {
    const reply = await request('POST', '/auth/google', undefined, { idToken });
    return { ...reply, cookie: reply.headers.get('set-cookie')?.split(';')[0] };
  }
  return { db, users, weddings, ceremonies, store, redis, weddingId, otherWeddingId, ownerId, managerId, guestId,
    request, login, token, secondToken, baseUrl };
}

module.exports = { managerFixture };
