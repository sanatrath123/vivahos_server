const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { test } = require('node:test');
const { OAuth2Client } = require('google-auth-library');
const { createGoogleVerifier } = require('../dist/config/google-auth.config');
const { userSchema } = require('../dist/models/user.model');

test('Google SDK verifies signed identity and rejects wrong audience, expired or unverified claims', async (context) => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  context.mock.method(OAuth2Client.prototype, 'getFederatedSignonCertsAsync', async () => ({
    certs: { synthetic: publicKey.export({ type: 'spki', format: 'pem' }) },
  }));
  const verifiedId = '123-synthetic.apps.googleusercontent.com';
  const now = Math.floor(Date.now() / 1_000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (overrides = {}) => {
    const header = encode({ alg: 'RS256', kid: 'synthetic' });
    const payload = encode({
      iss: 'https://accounts.google.com', aud: verifiedId, sub: 'synthetic-subject',
      email: 'USER@example.test', email_verified: true, name: 'Synthetic User',
      iat: now - 30, exp: now + 600, ...overrides,
    });
    const prefix = header + '.' + payload;
    return prefix + '.' + sign('RSA-SHA256', Buffer.from(prefix), privateKey).toString('base64url');
  };

  const verify = createGoogleVerifier(verifiedId);
  assert.deepEqual(await verify(token()), {
    googleId: 'synthetic-subject', email: 'user@example.test', name: 'Synthetic User', avatarUrl: null,
  });
  for (const claims of [{ aud: 'wrong-audience' }, { exp: now - 1 }, { email_verified: false }, { iss: 'https://other.example' }]) {
    await assert.rejects(verify(token(claims)), { code: 'UNAUTHENTICATED' });
  }
  await assert.rejects(verify(token().slice(0, -20) + 'tampered'), { code: 'UNAUTHENTICATED' });
});

test('user schema retains null ownership and applies the approved partial unique index', () => {
  const [ownership] = userSchema.indexes().filter(([keys]) => Object.hasOwn(keys, 'ownedWeddingId'));
  assert.equal(userSchema.path('ownedWeddingId').defaultValue, null);
  assert.deepEqual(ownership[0], { ownedWeddingId: 1 });
  assert.equal(ownership[1].unique, true);
  assert.deepEqual(ownership[1].partialFilterExpression, { ownedWeddingId: { $type: 'objectId' } });
});
