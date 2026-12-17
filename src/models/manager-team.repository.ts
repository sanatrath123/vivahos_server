import type { Types, Connection } from 'mongoose';
import { AppError } from '../utils/AppError.util';
import { userSchema, type UserRecord } from './user.model';
import { weddingSchema, type WeddingRecord } from './wedding.model';

type Ceremony = {
  weddingId: Types.ObjectId;
  name: string;
  assignedManagerId: Types.ObjectId | null;
};

export function createManagerTeamRepository(connection: Connection) {
  function collections() {
    const db = connection.db;
    if (connection.readyState !== 1 || !db) throw new Error('MongoDB is unavailable');
    return {
      weddings: connection.model<WeddingRecord>('Wedding', weddingSchema),
      users: connection.model<UserRecord>('User', userSchema),
      ceremonies: db.collection<Ceremony>('ceremonies'),
    };
  }

  return {
    async list(weddingId: string, adminId: string) {
      const { weddings, users, ceremonies } = collections();
      const wedding = await weddings.findOne({ _id: weddingId, adminId })
        .select('managerInviteToken managerIds').lean().exec();
      if (!wedding) throw new AppError('FORBIDDEN_ROLE');
      if (!wedding.managerIds.length) return { managerInviteToken: wedding.managerInviteToken, managers: [] };

      const managers = await users.find({
        _id: { $in: wedding.managerIds },
        memberships: { $elemMatch: { weddingId, role: 'MANAGER' } },
      }).select('name email avatarUrl').sort({ _id: 1 }).lean().exec();
      const assigned = await ceremonies.find({
        weddingId: wedding._id, assignedManagerId: { $in: managers.map(({ _id }) => _id) },
      }, { projection: { name: 1, assignedManagerId: 1 } }).sort({ _id: 1 }).toArray();
      const byManager = new Map<string, { _id: string; name: string }[]>();
      for (const ceremony of assigned) {
        if (!ceremony.assignedManagerId) continue;
        const key = ceremony.assignedManagerId.toHexString();
        const entry = { _id: ceremony._id.toHexString(), name: ceremony.name };
        const existing = byManager.get(key);
        if (existing) existing.push(entry);
        else byManager.set(key, [entry]);
      }
      return {
        managerInviteToken: wedding.managerInviteToken,
        managers: managers.map(({ _id, name, email, avatarUrl }) => ({
          _id: _id.toHexString(), name, email, avatarUrl: avatarUrl ?? null,
          assignedCeremonies: byManager.get(_id.toHexString()) ?? [],
        })),
      };
    },

    async committedRevocations(pending: ReadonlyMap<string, string>) {
      if (!pending.size) return [];
      const { users } = collections();
      const matches = await users.find({
        _id: { $in: Array.from(pending.keys()) },
      }).select('sessionEpoch').lean().exec();
      return matches.flatMap(({ _id, sessionEpoch }) => {
        const userId = _id.toHexString();
        return sessionEpoch && pending.get(userId) === sessionEpoch ? [{ userId, epoch: sessionEpoch }] : [];
      });
    },

    async resetInvite(weddingId: string, adminId: string, token: string) {
      const { weddings } = collections();
      const updated = await weddings.findOneAndUpdate({ _id: weddingId, adminId },
        { $set: { managerInviteToken: token } }, { returnDocument: 'after', runValidators: true })
        .select('managerInviteToken').lean().exec();
      if (!updated) throw new AppError('FORBIDDEN_ROLE');
      return updated.managerInviteToken;
    },

    async removalState(weddingId: string, adminId: string, managerId: string) {
      const { weddings, users } = collections();
      const wedding = await weddings.findOne({ _id: weddingId, adminId }).select('managerIds').lean().exec();
      if (!wedding) throw new AppError('FORBIDDEN_ROLE');
      const manager = await users.findById(managerId).select('sessionEpoch').lean().exec();
      if (!manager) throw new AppError('RESOURCE_NOT_FOUND');
      return { epoch: manager.sessionEpoch ?? '0', isMember: wedding.managerIds.some((id) => id.equals(managerId)) };
    },

    async remove(weddingId: string, adminId: string, managerId: string, epoch: string) {
      const { weddings, users, ceremonies } = collections();
      const session = await connection.startSession();
      try {
        await session.withTransaction(async () => {
          const wedding = await weddings.findOne({ _id: weddingId, adminId })
            .select('managerIds').session(session).lean().exec();
          if (!wedding) throw new AppError('FORBIDDEN_ROLE');
          const manager = await users.findById(managerId)
            .select('sessionEpoch defaultWeddingId ownedWeddingId').session(session).lean().exec();
          if (!manager) throw new AppError('RESOURCE_NOT_FOUND');
          if (manager.sessionEpoch === epoch) return; // Resume after MongoDB already committed.
          if (!wedding.managerIds.some((id) => id.equals(managerId))) throw new AppError('RESOURCE_NOT_FOUND');

          await weddings.updateOne({ _id: wedding._id }, { $pull: { managerIds: manager._id } }, { session });
          await users.updateOne({ _id: manager._id }, {
            $pull: { memberships: { weddingId: wedding._id, role: 'MANAGER' } },
            $set: {
              sessionEpoch: epoch,
              ...(manager.defaultWeddingId?.equals(wedding._id) ? { defaultWeddingId: manager.ownedWeddingId ?? null } : {}),
            },
          }, { session });
          await ceremonies.updateMany({ weddingId: wedding._id, assignedManagerId: manager._id },
            { $set: { assignedManagerId: null } }, { session });
        }, { readPreference: 'primary', writeConcern: { w: 'majority' } });
      } finally {
        await session.endSession();
      }
    },
  };
}
