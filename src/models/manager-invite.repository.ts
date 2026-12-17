import type { Connection, Types } from 'mongoose';
import { AppError } from '../utils/AppError.util';
import { userSchema, type UserRecord } from './user.model';
import { weddingSchema, type WeddingRecord } from './wedding.model';

const previewFields = '_id title brideName groomName';

export function createManagerInviteRepository(connection: Connection) {
  function weddingModel() {
    if (connection.readyState !== 1) throw new Error('MongoDB is unavailable');
    return connection.model<WeddingRecord>('Wedding', weddingSchema);
  }

  return {
    async preview(token: string) {
      const wedding = await weddingModel().findOne({ managerInviteToken: token }).select(previewFields).lean().exec();
      if (!wedding) throw new AppError('RESOURCE_NOT_FOUND');
      return { weddingId: wedding._id.toHexString(), title: wedding.title, brideName: wedding.brideName, groomName: wedding.groomName };
    },
    async claim(token: string, userId: string, sessionEpoch: string) {
      const weddings = weddingModel();
      const users = connection.model<UserRecord>('User', userSchema);
      const db = connection.db;
      if (!db) throw new Error('MongoDB is unavailable');
      const session = await connection.startSession();
      try {
        return await session.withTransaction(async () => {
          const wedding = await weddings.findOne({ managerInviteToken: token })
            .select('_id title adminId').session(session).lean().exec();
          if (!wedding) throw new AppError('RESOURCE_NOT_FOUND');
          const user = await users.findById(userId).select('memberships sessionEpoch').session(session).lean().exec();
          if (!user || (user.sessionEpoch ?? '0') !== sessionEpoch) throw new AppError('UNAUTHENTICATED');
          const previous = user.memberships.find(({ weddingId }) => weddingId.equals(wedding._id));
          if (wedding.adminId.equals(userId) || previous?.role === 'ADMIN') {
            throw new AppError('VALIDATION_ERROR');
          }
          if (previous && previous.role !== 'MANAGER') throw new AppError('FORBIDDEN_ROLE');

          // Include the token in the write filter. A reset racing this claim
          // must serialize against the same wedding document.
          const result = await weddings.updateOne({ _id: wedding._id, managerInviteToken: token },
            { $addToSet: { managerIds: user._id } }, { session });
          if (!result.matchedCount) throw new AppError('RESOURCE_NOT_FOUND');
          if (!previous) {
            await users.updateOne({ _id: user._id }, { $push: { memberships: {
              weddingId: wedding._id, role: 'MANAGER', guestId: null, isPhoneVerified: true, joinedAt: new Date(),
            } } }, { session, runValidators: true });
          }
          const ceremonies = await db.collection<{ weddingId: Types.ObjectId; assignedManagerId: Types.ObjectId }>('ceremonies')
            .find({ weddingId: wedding._id, assignedManagerId: user._id }, { projection: { _id: 1 }, session }).toArray();
          return {
            weddingId: wedding._id.toHexString(), title: wedding.title,
            assignedCeremonyIds: ceremonies.map(({ _id }) => _id.toHexString()),
          };
        }, { readPreference: 'primary', writeConcern: { w: 'majority' } });
      } finally {
        await session.endSession();
      }
    },
  };
}
