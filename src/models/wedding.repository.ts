import { mongo, Types, type Connection, type Model } from 'mongoose';
import { AppError } from '../utils/AppError.util';
import type { OnboardingInput, OnboardingResult } from '../types/onboarding';
import { createCollectionInitializer } from './initialize-model';
import { toSessionAdminProfile, userSchema, type UserRecord } from './user.model';
import { weddingSchema, type WeddingRecord } from './wedding.model';

export type InviteCodes = { universalInviteCode: string; managerInviteToken: string };

export function createWeddingRepository(connection: Connection) {
  let users: Model<UserRecord> | undefined;
  let weddings: Model<WeddingRecord> | undefined;
  const initializeWeddingIndexes = createCollectionInitializer();

  return async (userId: string, input: OnboardingInput, codes: InviteCodes): Promise<OnboardingResult> => {
    if (!/^[a-f0-9]{24}$/i.test(userId)) throw new AppError('UNAUTHENTICATED');
    if (connection.readyState !== 1) throw new Error('MongoDB is unavailable');
    const userModel = users ??= connection.model<UserRecord>('User', userSchema);
    const weddingModel = weddings ??= connection.model<WeddingRecord>('Wedding', weddingSchema);
    await initializeWeddingIndexes(weddingModel);

    const adminId = new Types.ObjectId(userId);
    const weddingId = new Types.ObjectId();
    const { brideName, groomName, title, primaryDate, masterBudget, adminPhone, hostSide } = input;
    const profile = {
      phone: adminPhone, hostSide, isOnboarded: true,
      subscription: { planStatus: 'FREE_V1' as const, amountPaid: 0, paidAt: null, transactionId: null },
    };
    const session = await connection.startSession();
    try {
      return await session.withTransaction(async (): Promise<OnboardingResult> => {
        // Competing onboarding requests contend on this one owner document.
        // A missing ownedWeddingId matches null for older user documents.
        const updated = await userModel.updateOne({ _id: adminId, ownedWeddingId: null }, {
          $set: { ownedWeddingId: weddingId, defaultWeddingId: weddingId, adminProfile: profile },
          $push: { memberships: { weddingId, role: 'ADMIN', guestId: null, isPhoneVerified: true, joinedAt: new Date() } },
        }, { session, runValidators: true });

        if (updated.matchedCount === 0) {
          const user = await userModel.findById(adminId).select('ownedWeddingId adminProfile').session(session).lean().exec();
          if (!user) throw new AppError('UNAUTHENTICATED');
          if (!user.ownedWeddingId || !user.adminProfile?.isOnboarded) return { kind: 'existing' };
          const wedding = await weddingModel.findOne({ _id: user.ownedWeddingId, adminId })
            .select('title').session(session).lean().exec();
          return wedding ? {
            kind: 'existing',
            workspace: {
              weddingId: wedding._id.toHexString(), title: wedding.title,
              adminProfile: toSessionAdminProfile(user.adminProfile),
            },
          } : { kind: 'existing' };
        }

        await new weddingModel({ _id: weddingId, adminId, brideName, groomName, title, primaryDate, masterBudget, ...codes })
          .save({ session });
        const id = weddingId.toHexString();
        return {
          kind: 'created',
          wedding: { _id: id, brideName, groomName, title, primaryDate: primaryDate.toISOString(), masterBudget, ...codes },
          workspace: { weddingId: id, title, adminProfile: profile },
        };
      }, { readPreference: 'primary', writeConcern: { w: 'majority' } });
    } catch (error) {
      if (error instanceof mongo.MongoServerError && error.code === 11000) {
        const keys: unknown = error.keyPattern;
        if (keys && typeof keys === 'object' && 'adminId' in keys) throw new AppError('ALREADY_EXISTS');
      }
      throw error;
    } finally {
      await session.endSession();
    }
  };
}
