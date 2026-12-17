const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Types } = require('mongoose');
const { managerFixture } = require('./support/manager-fixture.cjs');

test('Manager invite preview and concurrent repeat claims are scoped and preserve other memberships', {
  skip: !process.env.VIVAHOS_TEST_MONGOD && 'Set VIVAHOS_TEST_MONGOD for the isolated integration test',
  timeout: 30_000,
}, async (context) => {
  const { users, weddings, ceremonies, weddingId, otherWeddingId, managerId, request, login, token, redis } =
    await managerFixture(context);
  const link = '/invites/manager/' + token;
  const preview = await request('GET', link + '/preview');
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.body, { success: true, message: 'Manager invitation valid', data: {
    weddingId: weddingId.toHexString(), title: 'Synthetic Wedding', brideName: 'Synthetic Bride', groomName: 'Synthetic Groom',
  } });
  const unknown = '/invites/manager/' + 'a'.repeat(32);
  assert.equal((await request('GET', unknown + '/preview')).status, 404);
  assert.equal((await request('GET', '/invites/manager/malformed/preview')).status, 404);
  assert.equal((await request('POST', link + '/claim')).status, 401);
  const owner = await login('synthetic-owner');
  const guest = await login('synthetic-guest');
  const manager = await login('synthetic-manager');
  assert.ok(owner.cookie && guest.cookie && manager.cookie);
  assert.equal((await request('POST', link + '/claim', owner.cookie)).status, 400);
  assert.equal((await request('POST', link + '/claim', guest.cookie)).status, 403);
  assert.equal((await request('POST', unknown + '/claim', manager.cookie)).status, 404);
  const attempts = await Promise.all([
    request('POST', link + '/claim', manager.cookie), request('POST', link + '/claim', manager.cookie),
  ]);
  for (const attempt of attempts) {
    assert.equal(attempt.status, 200);
    assert.deepEqual(attempt.body.data, { weddingId: weddingId.toHexString(), role: 'MANAGER', assignedCeremonyIds: [] });
  }
  const assigned = new Types.ObjectId();
  await ceremonies.insertMany([
    { _id: assigned, weddingId, assignedManagerId: managerId },
    { weddingId: otherWeddingId, assignedManagerId: managerId },
  ]);
  const repeat = await request('POST', link + '/claim', manager.cookie);
  assert.deepEqual(repeat.body.data.assignedCeremonyIds, [assigned.toHexString()]);
  const user = await users.findOne({ _id: managerId });
  assert.equal(user.memberships.length, 2);
  assert.equal(user.memberships.filter(({ weddingId: id }) => id.equals(weddingId)).length, 1);
  assert.deepEqual((await weddings.findOne({ _id: weddingId })).managerIds.map(String), [managerId.toHexString()]);
  const me = await request('GET', '/auth/me', manager.cookie);
  assert.deepEqual(me.body.data.user.memberships.map(({ weddingId: id }) => id).sort(),
    [weddingId.toHexString(), otherWeddingId.toHexString()].sort());
  assert.equal((await users.findOne({ googleId: 'synthetic-guest' })).memberships[0].role, 'GUEST');
  await redis.sendCommand(['SET', 'rl:AUTH_TIER:127.0.0.1', '15', 'EX', '900']);
  assert.equal((await request('GET', link + '/preview')).status, 429);
});
