const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createManagerTeamRepository } = require('../dist/models/manager-team.repository');
const { createManagerTeamService } = require('../dist/services/manager-team.service');
const { managerFixture } = require('./support/manager-fixture.cjs');

const frontendOrigin = 'http://localhost:5173';
const STALE_SESSION = 'synthetic-pre-removal-sign-in';

test('Manager claims unlock wedding reads and the Admin roster resumes tenant-scoped session revocation', {
  skip: !process.env.VIVAHOS_TEST_MONGOD && 'Set VIVAHOS_TEST_MONGOD for the isolated integration test',
  timeout: 30_000,
}, async (context) => {
  let revocationFailures = 2;
  const f = await managerFixture(context, ({ mongo, store }) => {
    const finish = store.finishManagerRevocation.bind(store);
    store.finishManagerRevocation = async (...args) => {
      if (revocationFailures-- > 0) throw new Error('Injected Redis revocation failure');
      return finish(...args);
    };
    return { managerTeam: createManagerTeamService(createManagerTeamRepository(mongo.connection), store, frontendOrigin) };
  });
  const weddingPath = '/weddings/' + f.weddingId;
  const base = weddingPath + '/managers';
  const otherBase = '/weddings/' + f.otherWeddingId + '/managers';
  const preview = (token) => '/invites/manager/' + token + '/preview';
  const claim = (token) => '/invites/manager/' + token + '/claim';
  const cookie = async (identity) => {
    const response = await f.login(identity);
    assert.equal(response.status, 200);
    assert.ok(response.cookie);
    return response.cookie;
  };
  const admin = await cookie('synthetic-owner');
  const managerFirst = await cookie('synthetic-manager');
  const otherAdmin = await cookie('synthetic-other-admin');

  const empty = await f.request('GET', base, admin);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, {
    success: true, message: 'Managers fetched successfully',
    data: { managerInviteToken: f.token, managerInviteUrl: frontendOrigin + '/join/manager/' + f.token, managers: [] },
  });
  assert.equal((await f.request('GET', base)).status, 401);
  for (const [method, path] of [['GET', base], ['POST', base + '/reset-invite'], ['DELETE', base + '/' + f.managerId]]) {
    for (const unauthorized of [managerFirst, otherAdmin]) {
      const denied = await f.request(method, path, unauthorized);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'FORBIDDEN_ROLE');
    }
  }
  assert.equal((await f.request('GET', otherBase, admin)).status, 403);
  assert.equal((await f.request('DELETE', base + '/malformed', admin)).status, 400);
  assert.equal((await f.request('DELETE', base + '/' + f.guestId, admin)).status, 404);

  assert.equal((await f.request('GET', weddingPath, managerFirst)).status, 403);
  assert.equal((await f.request('POST', claim(f.token), managerFirst)).status, 200);
  const joined = await f.request('GET', weddingPath, managerFirst);
  assert.equal(joined.status, 200);
  assert.equal(joined.body.data._id, f.weddingId.toString());
  assert.equal(joined.body.data.myRole, 'MANAGER');
  for (const field of ['masterBudget', 'managerInviteToken', 'managerInviteUrl', 'totalStorageUsedBytes']) {
    assert.equal(Object.hasOwn(joined.body.data, field), false);
  }
  assert.equal((await f.request('PATCH', weddingPath, managerFirst, { title: 'Disallowed Change' })).status, 403);
  const change = await f.request('PATCH', weddingPath, admin, { title: 'Updated Synthetic Wedding' });
  assert.equal(change.status, 200);
  assert.equal((await f.request('GET', weddingPath, managerFirst)).body.data.title, 'Updated Synthetic Wedding');
  const managerSecond = await cookie('synthetic-manager');
  const ceremony = await f.ceremonies.insertOne({ weddingId: f.weddingId, name: 'Haldi', assignedManagerId: f.managerId });
  const otherCeremony = await f.ceremonies.insertOne({
    weddingId: f.otherWeddingId, name: 'Other Wedding Ceremony', assignedManagerId: f.managerId,
  });
  const roster = await f.request('GET', base, admin);
  assert.equal(roster.status, 200);
  assert.deepEqual(roster.body.data.managers, [{
    _id: f.managerId.toString(), name: 'synthetic-manager', email: 'synthetic-manager@example.test',
    avatarUrl: null, assignedCeremonies: [{ _id: ceremony.insertedId.toString(), name: 'Haldi' }],
  }]);

  const reset = await f.request('POST', base + '/reset-invite', admin);
  assert.equal(reset.status, 200);
  assert.equal(reset.body.message, 'Manager invitation link reset successfully');
  const newToken = reset.body.data.managerInviteToken;
  assert.match(newToken, /^[a-f0-9]{32}$/);
  assert.notEqual(newToken, f.token);
  assert.deepEqual(reset.body.data, { managerInviteToken: newToken, managerInviteUrl: frontendOrigin + '/join/manager/' + newToken });
  const adminDetails = await f.request('GET', weddingPath, admin);
  assert.equal(adminDetails.status, 200);
  assert.equal(adminDetails.body.data.managerInviteToken, newToken);
  assert.equal(adminDetails.body.data.managerInviteUrl, reset.body.data.managerInviteUrl);
  assert.equal((await f.request('GET', preview(f.token))).status, 404);
  assert.equal((await f.request('POST', claim(f.token), managerFirst)).status, 404);
  assert.equal((await f.request('GET', preview(newToken))).status, 200);
  assert.equal((await f.request('POST', claim(newToken), managerFirst)).status, 200);
  assert.equal((await f.request('GET', preview(f.secondToken))).status, 200);

  const indexKey = 'user_sessions:' + f.managerId;
  const keys = await f.redis.client.sMembers(indexKey);
  assert.equal(keys.length, 2);
  const stale = JSON.parse(await f.redis.client.get(keys[0]));
  for (const key of [...keys, indexKey]) await f.redis.client.expire(key, 3);
  for (const session of [managerFirst, managerSecond]) {
    assert.equal((await f.request('GET', '/auth/me', session)).status, 200);
  }
  for (const key of [...keys, indexKey]) assert.ok(await f.redis.client.ttl(key) > 86_300);

  const cache = 'cache:wedding:' + f.weddingId + ':ceremonies';
  const otherCache = 'cache:wedding:' + f.otherWeddingId + ':ceremonies';
  await f.redis.client.mSet({ [cache]: 'target cache', [otherCache]: 'other cache' });
  const removalPath = base + '/' + f.managerId;
  // Simulate the interval after the fence is installed but before MongoDB commits.
  await f.store.beginManagerRevocation(f.managerId.toString(), f.weddingId.toString(), '0', true);
  const inFlight = await f.request('GET', base, admin);
  assert.equal(inFlight.status, 200);
  assert.equal(inFlight.body.data.managers.length, 1);
  assert.equal(await f.redis.client.get(cache), 'target cache');
  const failed = await f.request('DELETE', removalPath, admin);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error.code, 'INTERNAL_SERVER_ERROR');
  const removed = await f.users.findOne({ _id: f.managerId });
  assert.deepEqual(removed.memberships.map(({ weddingId }) => weddingId.toString()), [f.otherWeddingId.toString()]);
  assert.deepEqual((await f.weddings.findOne({ _id: f.weddingId })).managerIds, []);
  assert.equal((await f.ceremonies.findOne({ _id: ceremony.insertedId })).assignedManagerId, null);
  assert.ok((await f.ceremonies.findOne({ _id: otherCeremony.insertedId })).assignedManagerId.equals(f.managerId));
  for (const session of [managerFirst, managerSecond]) {
    assert.equal((await f.request('GET', '/auth/me', session)).status, 401);
  }
  assert.equal((await f.request('POST', claim(newToken), managerFirst)).status, 401);
  const pendingLogin = await f.login('synthetic-manager');
  assert.equal(pendingLogin.status, 401);
  assert.equal(pendingLogin.cookie, undefined);
  for (const key of keys) assert.equal(await f.redis.client.exists(key), 1);

  const otherRoster = await f.request('GET', otherBase, otherAdmin);
  assert.equal(otherRoster.status, 200);
  assert.equal(otherRoster.body.data.managers.length, 1);
  assert.equal((await f.request('GET', base, otherAdmin)).status, 403);
  assert.equal((await f.request('GET', base, admin)).status, 500);
  assert.equal((await f.login('synthetic-manager')).status, 401);

  // A separate page load only requests the roster. It has no saved DELETE target.
  const reload = await f.request('GET', base, admin);
  assert.equal(reload.status, 200);
  assert.deepEqual(reload.body.data.managers, []);
  assert.equal(await f.redis.client.exists('wedding_manager_revocations:' + f.weddingId), 0);
  assert.equal(await f.redis.client.exists(indexKey), 0);
  for (const key of keys) assert.equal(await f.redis.client.exists(key), 0);
  for (const session of [managerFirst, managerSecond]) {
    assert.equal((await f.request('GET', '/auth/me', session)).status, 401);
  }
  assert.equal((await f.request('GET', weddingPath, managerFirst)).status, 401);
  assert.equal(await f.redis.client.get(cache), null);
  assert.equal(await f.redis.client.get(otherCache), 'other cache');
  const retry = await f.request('DELETE', removalPath, admin);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body, {
    success: true, message: 'Manager removed and active sessions terminated',
    data: { removedManagerId: f.managerId.toString() },
  });

  f.store.allowCreation(stale);
  await assert.rejects(f.store.set(STALE_SESSION, stale), { code: 'UNAUTHENTICATED' });
  assert.equal(await f.redis.client.exists('sess:' + STALE_SESSION), 0);
  const fresh = await cookie('synthetic-manager');
  const freshMe = await f.request('GET', '/auth/me', fresh);
  assert.equal(freshMe.status, 200);
  assert.deepEqual(freshMe.body.data.user.memberships.map(({ weddingId }) => weddingId), [f.otherWeddingId.toString()]);
  assert.equal(freshMe.body.data.user.sessionEpoch, undefined);
  assert.equal((await f.request('GET', weddingPath, fresh)).status, 403);
  assert.equal((await f.request('POST', claim(newToken), fresh)).status, 200);
  assert.equal((await f.request('GET', otherBase, otherAdmin)).body.data.managers.length, 1);
});
