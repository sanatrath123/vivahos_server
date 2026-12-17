import { randomUUID } from 'node:crypto';
import { RedisStore } from 'connect-redis';
import type { SessionData } from 'express-session';
import type { SessionUser } from '../types/auth';
import type { createRedisConnection } from './redis.config';
import { AppError } from '../utils/AppError.util';

export const SESSION_TTL_SECONDS = 24 * 60 * 60;
type RedisConnection = Pick<ReturnType<typeof createRedisConnection>, 'client' | 'sendCommand'>;
type Callback = (error?: unknown) => void;
type GetCallback = (error?: unknown, session?: SessionData | null) => void;

const requireCurrentEpoch = `
  if redis.call('EXISTS', KEYS[3]) == 1 or
      (redis.call('GET', KEYS[4]) or '0') ~= ARGV[1] then return 0 end
`;
const beginRevocation = `
  local pending = redis.call('GET', KEYS[1])
  if pending then
    if string.sub(pending, 1, #ARGV[1]) == ARGV[1] then
      redis.call('HSET', KEYS[3], ARGV[5], pending)
      return {1, pending}
    end
    return {-1, ''}
  end
  local current = redis.call('GET', KEYS[2]) or '0'
  if current ~= ARGV[3] then return {0, ''} end
  if ARGV[4] == '0' then
    if string.sub(current, 1, #ARGV[1]) == ARGV[1] then return {2, current} end
    return {0, ''}
  end
  redis.call('HSET', KEYS[3], ARGV[5], ARGV[2])
  redis.call('SET', KEYS[1], ARGV[2])
  return {1, ARGV[2]}
`;
const finishRevocation = `
  local pending = redis.call('GET', KEYS[1])
  if pending ~= ARGV[1] then
    if redis.call('GET', KEYS[2]) == ARGV[1] or ARGV[3] == '1' then return 1 end
    return 0
  end
  for _, sessionKey in ipairs(redis.call('SMEMBERS', KEYS[3])) do
    redis.call('DEL', sessionKey)
  end
  redis.call('SET', KEYS[2], ARGV[1])
  redis.call('HDEL', KEYS[5], ARGV[2])
  redis.call('DEL', KEYS[1], KEYS[3], KEYS[4])
  return 1
`;

// The index contains full session keys, as required by the revocation contract.
// Each mutation touches the key and index in one Redis operation. A stale
// update or touch can never recreate a deleted session.
const writeSession = requireCurrentEpoch + `
  if ARGV[2] == '0' and redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('SADD', KEYS[2], KEYS[1])
  redis.call('EXPIRE', KEYS[2], ARGV[3])
  redis.call('SET', KEYS[1], ARGV[4], 'EX', ARGV[3])
  return 1
`;
const touchSession = requireCurrentEpoch + `
  if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('SADD', KEYS[2], KEYS[1])
  redis.call('EXPIRE', KEYS[2], ARGV[2])
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  return 1
`;
const deleteSession = `
  redis.call('DEL', KEYS[1])
  redis.call('SREM', KEYS[2], KEYS[1])
`;
const replaceSession = requireCurrentEpoch + `
  if redis.call('GET', KEYS[1]) ~= ARGV[2] then return 0 end
  redis.call('SET', KEYS[1], ARGV[3], 'KEEPTTL')
  return 1
`;

function finish(operation: Promise<void>, callback?: Callback) {
  return callback ? operation.then(() => callback(), (error: unknown) => callback(error)) : operation;
}

export class IndexedRedisSessionStore extends RedisStore {
  private readonly newSessions = new WeakSet<SessionData>();

  constructor(private readonly redis: RedisConnection) {
    super({ client: redis.client, prefix: 'sess:', ttl: SESSION_TTL_SECONDS });
  }

  allowCreation(session: SessionData) {
    this.newSessions.add(session);
  }

  private sessionKey(sid: string) {
    return this.prefix + sid;
  }

  private revocationKeys(userId: string) {
    return [`user_revocation_pending:${userId}`, `user_session_epoch:${userId}`];
  }

  private pendingWeddingRevocations(weddingId: string) {
    return `wedding_manager_revocations:${weddingId}`;
  }

  async pendingManagerRevocations(weddingId: string) {
    const entries = await this.redis.sendCommand<string[]>(['HGETALL', this.pendingWeddingRevocations(weddingId)]);
    const pending = new Map<string, string>();
    for (let i = 0; i < entries.length; i += 2) {
      pending.set(entries[i]!, entries[i + 1]!);
    }
    return pending;
  }

  private run(script: string, sid: string, userId: string, ...args: string[]) {
    return this.redis.sendCommand<number>([
      'EVAL', script, '4', this.sessionKey(sid), `user_sessions:${userId}`, ...this.revocationKeys(userId), ...args,
    ]);
  }

  // Keep the fence while a deletion is being repaired. The MongoDB epoch
  // and Redis epoch also reject sign-ins that read privileges before removal.
  async beginManagerRevocation(userId: string, weddingId: string, epoch: string, isMember: boolean) {
    const prefix = weddingId + ':';
    const [state, nextEpoch] = await this.redis.sendCommand<[number, string]>([
      'EVAL', beginRevocation, '3', ...this.revocationKeys(userId), this.pendingWeddingRevocations(weddingId),
      prefix, prefix + randomUUID(), epoch, isMember ? '1' : '0', userId,
    ]);
    if (state === -1) throw new Error('Another Manager removal requires completion');
    if (state === 0) throw new AppError('RESOURCE_NOT_FOUND');
    return { epoch: nextEpoch, completed: state === 2 };
  }

  async finishManagerRevocation(userId: string, weddingId: string, epoch: string, allowSuperseded = false) {
    const finished = await this.redis.sendCommand<number>([
      'EVAL', finishRevocation, '5', ...this.revocationKeys(userId),
      `user_sessions:${userId}`, `cache:wedding:${weddingId}:ceremonies`, this.pendingWeddingRevocations(weddingId),
      epoch, userId, allowSuperseded ? '1' : '0',
    ]);
    if (finished !== 1) throw new Error('Manager removal revocation fence changed');
  }

  override get(sid: string, callback?: GetCallback) {
    const operation = (async () => {
      const session: SessionData | null | undefined = await super.get(sid);
      if (!session?.user) return session ?? null;
      const [pending, epoch] = await this.redis.sendCommand<[string | null, string | null]>([
        'MGET', ...this.revocationKeys(session.user.userId),
      ]);
      return pending === null && (epoch ?? '0') === (session.user.sessionEpoch ?? '0') ? session : null;
    })();
    return callback ? operation.then((session) => callback(null, session), (error: unknown) => callback(error)) : operation;
  }

  override set(sid: string, session: SessionData, callback?: Callback) {
    const canCreate = this.newSessions.delete(session);
    return finish((async () => {
      if (!session.user?.userId) throw new AppError('UNAUTHENTICATED');
      const written = await this.run(
        writeSession, sid, session.user.userId, session.user.sessionEpoch ?? '0', canCreate ? '1' : '0',
        String(SESSION_TTL_SECONDS), this.serializer.stringify(session),
      );
      if (written !== 1) throw new AppError('UNAUTHENTICATED');
    })(), callback);
  }

  override touch(sid: string, session: SessionData, callback?: Callback) {
    return finish((async () => {
      if (session.user?.userId) {
        await this.run(touchSession, sid, session.user.userId, session.user.sessionEpoch ?? '0', String(SESSION_TTL_SECONDS));
      }
    })(), callback);
  }

  async revoke(sid: string, userId: string) {
    await this.run(deleteSession, sid, userId);
  }

  async updateUser(sid: string, userId: string, update: (current: SessionUser) => SessionUser) {
    const key = this.sessionKey(sid);
    for (let attempt = 0; attempt < 4; attempt++) {
      const stored = await this.redis.sendCommand<string | null>(['GET', key]);
      if (stored === null) throw new AppError('UNAUTHENTICATED');
      const session = await this.serializer.parse(stored);
      if (session.user?.userId !== userId) throw new AppError('UNAUTHENTICATED');
      const user = update(session.user);
      if (user === session.user) return;
      // Keep the exact stored value as the compare key so simultaneous auth
      // changes are preserved, and an expired or revoked session stays gone.
      const replaced = await this.run(replaceSession, sid, userId,
        session.user.sessionEpoch ?? '0', stored, this.serializer.stringify({ ...session, user }));
      if (replaced === 1) return;
    }
    if (!await this.get(sid)) throw new AppError('UNAUTHENTICATED');
    throw new Error('Session changed while it was being refreshed');
  }

  override destroy(sid: string, callback?: Callback) {
    return finish((async () => {
      const session: SessionData | null | undefined = await super.get(sid);
      if (session?.user?.userId) {
        await this.revoke(sid, session.user.userId);
      } else if (session) {
        await this.redis.sendCommand(['DEL', this.sessionKey(sid)]);
      }
    })(), callback);
  }
}
