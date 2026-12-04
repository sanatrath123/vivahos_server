const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { Types } = require('mongoose');
const { createMongoConnection } = require('../dist/config/db.config');
const { createGoogleUserRepository } = require('../dist/models/auth.repository');
const { userSchema } = require('../dist/models/user.model');
const { freePort } = require('./support/local-redis.cjs');

const mongod = process.env.VIVAHOS_TEST_MONGOD;

test('MongoDB upserts by Google subject and scopes the enriched membership snapshot', {
  skip: !mongod && 'Set VIVAHOS_TEST_MONGOD to run the isolated MongoDB integration test',
  timeout: 20_000,
}, async (context) => {
  const directory = await mkdtemp(resolve('dist', '.auth-mongo-'));
  const port = await freePort();
  const child = spawn(mongod, ['--bind_ip', '127.0.0.1', '--port', String(port), '--dbpath', directory]);
  const closed = once(child, 'close');
  void closed.catch(() => {});
  const mongo = createMongoConnection(`mongodb://127.0.0.1:${port}/test`);
  const { connection } = mongo;
  context.after(async () => {
    await mongo.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });

  const signal = AbortSignal.timeout(8_000);
  await Promise.race([
    (async () => {
      let output = '';
      while (!output.includes('Waiting for connections')) {
        const [chunk] = await once(child.stdout, 'data', { signal });
        output = (output + chunk).slice(-16_384);
      }
      child.stdout.resume();
    })(),
    closed.then(() => { throw new Error('Isolated MongoDB exited before it was ready'); }),
  ]);
  await mongo.connect(signal);
  assert.equal(connection.name, 'VivahOS');
  const model = connection.model('User', userSchema);
  const createIndexes = model.createIndexes.bind(model);
  let indexAttempts = 0;
  context.mock.method(model, 'createIndexes', async () => {
    if (++indexAttempts === 1) throw new Error('synthetic initial index outage');
    return createIndexes();
  });
  const save = createGoogleUserRepository(connection);
  const firstIdentity = { googleId: 'first-subject', email: 'first@example.test', name: 'First User', avatarUrl: null };
  const secondIdentity = { googleId: 'second-subject', email: 'second@example.test', name: 'Second User', avatarUrl: null };
  const firstAttempt = await Promise.allSettled([save(firstIdentity), save(secondIdentity)]);
  assert.deepEqual(firstAttempt.map(({ status, reason }) => [status, reason.message]), [
    ['rejected', 'synthetic initial index outage'], ['rejected', 'synthetic initial index outage'],
  ]);
  assert.equal(indexAttempts, 1);
  assert.equal(await model.countDocuments(), 0);
  const [first, second, duplicate] = await Promise.all([save(firstIdentity), save(secondIdentity), save(firstIdentity)]);
  assert.equal(indexAttempts, 2);
  const indexes = await model.listIndexes();
  assert.ok(indexes.some((index) => index.key.googleId === 1 && index.unique));
  assert.ok(indexes.some((index) => index.key.email === 1 && index.unique));
  assert.equal(first.userId, duplicate.userId);
  assert.notEqual(first.userId, second.userId);
  assert.equal(first.ownedWeddingId, null);
  assert.equal(second.ownedWeddingId, null);
  assert.deepEqual(first.memberships, []);
  assert.equal(await connection.db.collection('users').countDocuments(), 2);
  assert.equal(await connection.getClient().db('test').listCollections({ name: 'users' }).hasNext(), false);
  await assert.rejects(save({ ...firstIdentity, googleId: 'unrelated-subject' }), { code: 'UNAUTHENTICATED' });
  assert.equal(await connection.db.collection('users').countDocuments(), 2);

  const managerWeddingId = new Types.ObjectId();
  const guestWeddingId = new Types.ObjectId();
  const unrelatedWeddingId = new Types.ObjectId();
  const managerCeremonyId = new Types.ObjectId();
  const userId = new Types.ObjectId(first.userId);
  await connection.db.collection('weddings').insertMany([
    { _id: managerWeddingId, title: 'Managed Wedding' },
    { _id: guestWeddingId, title: 'Guest Wedding' },
    { _id: unrelatedWeddingId, title: 'Unrelated Wedding' },
  ]);
  await connection.db.collection('ceremonies').insertMany([
    { _id: managerCeremonyId, weddingId: managerWeddingId, assignedManagerId: userId },
    { weddingId: managerWeddingId, assignedManagerId: new Types.ObjectId() },
    { weddingId: guestWeddingId, assignedManagerId: userId },
    { weddingId: unrelatedWeddingId, assignedManagerId: userId },
  ]);
  await connection.db.collection('users').updateOne({ _id: userId }, { $set: {
    defaultWeddingId: managerWeddingId,
    memberships: [
      { weddingId: managerWeddingId, role: 'MANAGER', guestId: null, isPhoneVerified: true, joinedAt: new Date() },
      { weddingId: guestWeddingId, role: 'GUEST', guestId: null, isPhoneVerified: false, joinedAt: new Date() },
    ],
  } });
  const saved = await save({ ...firstIdentity, name: 'Updated Profile' });
  assert.equal(saved.userId, first.userId);
  assert.equal(saved.name, 'Updated Profile');
  assert.equal(saved.activeWeddingId, managerWeddingId.toHexString());
  assert.equal(saved.activeRole, 'MANAGER');
  assert.deepEqual(saved.memberships.map(({ weddingTitle, assignedCeremonyIds }) => ({ weddingTitle, assignedCeremonyIds })), [
    { weddingTitle: 'Managed Wedding', assignedCeremonyIds: [managerCeremonyId.toHexString()] },
    { weddingTitle: 'Guest Wedding', assignedCeremonyIds: [] },
  ]);
});
