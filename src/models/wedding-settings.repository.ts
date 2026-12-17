import type { Connection, Types } from 'mongoose';
import type { WeddingPatch } from '../types/wedding';
import { weddingSchema, type WeddingRecord } from './wedding.model';

const memberFields = '_id title brideName groomName primaryDate universalInviteCode youtubeLiveUrl';
const adminFields = memberFields + ' masterBudget managerInviteToken totalStorageUsedBytes';

export type StoredMemberWedding = Pick<WeddingRecord,
  'title' | 'brideName' | 'groomName' | 'primaryDate' | 'universalInviteCode' | 'youtubeLiveUrl'
> & { _id: Types.ObjectId };
export type StoredAdminWedding = StoredMemberWedding &
  Pick<WeddingRecord, 'masterBudget' | 'managerInviteToken' | 'totalStorageUsedBytes'>;

export function createWeddingSettingsRepository(connection: Connection) {
  function getModel() {
    if (connection.readyState !== 1) throw new Error('MongoDB is unavailable');
    return connection.model<WeddingRecord>('Wedding', weddingSchema);
  }

  return {
    findForMember(weddingId: string) {
      return getModel().findById(weddingId).select(memberFields).lean<StoredMemberWedding | null>().exec();
    },
    findForAdmin(weddingId: string, adminId: string) {
      return getModel().findOne({ _id: weddingId, adminId }).select(adminFields).lean<StoredAdminWedding | null>().exec();
    },
    updateForAdmin(weddingId: string, adminId: string, changes: WeddingPatch) {
      return getModel().findOneAndUpdate({ _id: weddingId, adminId }, { $set: changes }, {
        returnDocument: 'after', runValidators: true,
      }).select(adminFields).lean<StoredAdminWedding | null>().exec();
    },
  };
}
