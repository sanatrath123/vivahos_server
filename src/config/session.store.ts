import { RedisStore } from 'connect-redis';
import type { SessionData } from 'express-session';
import type { SessionUser } from '../types/auth';
import type { createRedisConnection } from './redis.config';
import { AppError } from '../utils/AppError.util';

export const SESSION_TTL_SECONDS = 24 * 60 * 60;
type RedisConnection = Pick<ReturnType<typeof createRedisConnection>, 'client' | 'sendCommand'>;
type Callback = (error?: unknown) => void;

// The index contains full session keys, as required by the revocation contract.
// Each mutation touches the key and index in one Redis operation. A stale
// update or touch can never recreate a deleted session.
const writeSession = `
  if ARGV[1] == '0' and redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('SADD', KEYS[2], KEYS[1])
  redis.call('EXPIRE', KEYS[2], ARGV[2])
  redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[2])
  return 1
`;
const touchSession = `
  if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('SADD', KEYS[2], KEYS[1])
  redis.call('EXPIRE', KEYS[2], ARGV[1])
  redis.call('EXPIRE', KEYS[1], ARGV[1])
  return 1
`;
const deleteSession = `
  redis.call('DEL', KEYS[1])
  redis.call('SREM', KEYS[2], KEYS[1])
`;
const replaceSession = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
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

  private run(script: string, sid: string, userId: string, ...args: string[]) {
    return this.redis.sendCommand<number>([
      'EVAL', script, '2', this.sessionKey(sid), `user_sessions:${userId}`, ...args,
    ]);
  }

  override set(sid: string, session: SessionData, callback?: Callback) {
    const canCreate = this.newSessions.delete(session);
    return finish((async () => {
      if (!session.user?.userId) throw new AppError('UNAUTHENTICATED');
      const written = await this.run(
        writeSession, sid, session.user.userId, canCreate ? '1' : '0',
        String(SESSION_TTL_SECONDS), this.serializer.stringify(session),
      );
      if (written !== 1) throw new AppError('UNAUTHENTICATED');
    })(), callback);
  }

  override touch(sid: string, session: SessionData, callback?: Callback) {
    return finish((async () => {
      if (session.user?.userId) {
        await this.run(touchSession, sid, session.user.userId, String(SESSION_TTL_SECONDS));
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
      const replaced = await this.redis.sendCommand<number>([
        'EVAL', replaceSession, '1', key, stored, this.serializer.stringify({ ...session, user }),
      ]);
      if (replaced === 1) return;
    }
    throw new Error('Session changed while it was being refreshed');
  }

  override destroy(sid: string, callback?: Callback) {
    return finish((async () => {
      const session: SessionData | null | undefined = await this.get(sid);
      if (session?.user?.userId) {
        await this.revoke(sid, session.user.userId);
      } else if (session) {
        await this.redis.sendCommand(['DEL', this.sessionKey(sid)]);
      }
    })(), callback);
  }
}
