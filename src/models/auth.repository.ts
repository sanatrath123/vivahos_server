import { mongo, type Connection, type Model, type Types } from 'mongoose';
import { userSchema, type UserRecord } from './user.model';
import type { SaveGoogleUser } from '../services/auth.service';
import type { SessionMembership } from '../types/auth';
import { AppError } from '../utils/AppError.util';

function isIdentityDuplicate(error: unknown) {
  if (!(error instanceof mongo.MongoServerError) || error.code !== 11000) return false;
  const keyPattern: unknown = error.keyPattern;
  return typeof keyPattern === 'object' && keyPattern !== null &&
    ('googleId' in keyPattern || 'email' in keyPattern);
}

export function createGoogleUserRepository(connection: Connection): SaveGoogleUser {
  let users: Model<UserRecord> | undefined;
  let initialization: Promise<void> | undefined;

  return async ({ googleId, email, name, avatarUrl }) => {
    const db = connection.db;
    if (connection.readyState !== 1 || !db) throw new Error('MongoDB is unavailable');
    users ??= connection.model<UserRecord>('User', userSchema);
    const model = users;
    // Model.init() caches rejected promises. Retry explicit initialization
    // after transient failures and share each attempt across sign-ins.
    initialization ??= (async () => {
      await model.createCollection();
      await model.createIndexes();
    })().catch((error: unknown) => {
      initialization = undefined;
      throw error;
    });
    await initialization;

    const filter = { googleId };
    const update = { $set: { email, name, avatarUrl, lastLoginAt: new Date() } };
    const options = { returnDocument: 'after', runValidators: true } as const;
    let user;
    try {
      user = await model.findOneAndUpdate(filter, update, { ...options, upsert: true }).lean().exec();
    } catch (error) {
      if (!isIdentityDuplicate(error)) throw error;
      // A concurrent sign-in may already have inserted this subject. Never
      // use email as an alternative identity lookup.
      try {
        user = await model.findOneAndUpdate(filter, update, options).lean().exec();
      } catch (retryError) {
        if (!isIdentityDuplicate(retryError)) throw retryError;
        throw new AppError('UNAUTHENTICATED');
      }
      if (!user) throw new AppError('UNAUTHENTICATED');
    }
    if (!user) throw new Error('User upsert did not return a document');

    const weddingIds = user.memberships.map(({ weddingId }) => weddingId);
    const managerWeddingIds = user.memberships.filter(({ role }) => role === 'MANAGER').map(({ weddingId }) => weddingId);
    const [weddings, ceremonies] = await Promise.all([
      weddingIds.length ? db.collection<{ title: string }>('weddings')
        .find({ _id: { $in: weddingIds } }, { projection: { title: 1 } }).toArray() : [],
      managerWeddingIds.length ? db.collection<{ weddingId: Types.ObjectId; assignedManagerId: Types.ObjectId }>('ceremonies')
        .find({ weddingId: { $in: managerWeddingIds }, assignedManagerId: user._id }, { projection: { weddingId: 1 } }).toArray() : [],
    ]);

    const titles = new Map(weddings.map(({ _id, title }) => [_id.toHexString(), title]));
    const memberships: SessionMembership[] = [];
    for (const member of user.memberships) {
      const weddingId = member.weddingId.toHexString();
      const weddingTitle = titles.get(weddingId);
      if (typeof weddingTitle !== 'string') continue;
      memberships.push({
        weddingId,
        weddingTitle,
        role: member.role,
        guestId: member.guestId?.toHexString() ?? null,
        isPhoneVerified: member.isPhoneVerified,
        assignedCeremonyIds: member.role === 'MANAGER'
          ? ceremonies.filter((ceremony) => ceremony.weddingId.equals(member.weddingId)).map(({ _id }) => _id.toHexString())
          : [],
      });
    }
    const ownedWeddingId = user.ownedWeddingId?.toHexString() ?? null;
    const defaultWeddingId = user.defaultWeddingId?.toHexString() ?? null;
    const active = memberships.find(({ weddingId }) => weddingId === (defaultWeddingId ?? ownedWeddingId));
    const profile = ownedWeddingId ? user.adminProfile : null;

    return {
      userId: user._id.toHexString(),
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
      ownedWeddingId,
      defaultWeddingId,
      isOnboarded: profile?.isOnboarded ?? false,
      activeWeddingId: active?.weddingId ?? null,
      activeRole: active?.role ?? null,
      assignedCeremonyIds: active?.assignedCeremonyIds ?? [],
      isPhoneVerified: active?.isPhoneVerified ?? false,
      memberships,
      adminProfile: profile ? {
        phone: profile.phone,
        hostSide: profile.hostSide,
        isOnboarded: profile.isOnboarded,
        subscription: {
          planStatus: profile.subscription.planStatus,
          amountPaid: profile.subscription.amountPaid,
          paidAt: profile.subscription.paidAt?.toISOString() ?? null,
          transactionId: profile.subscription.transactionId ?? null,
        },
      } : null,
    };
  };
}
