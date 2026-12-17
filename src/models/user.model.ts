import { Schema, type InferSchemaType } from 'mongoose';
import { hostSides, planStatuses, weddingRoles, type AdminProfile } from '../types/auth';

const subscription = new Schema({
  planStatus: { type: String, enum: planStatuses, required: true, default: 'FREE_V1' },
  amountPaid: { type: Number, required: true, default: 0, min: 0 },
  paidAt: { type: Date, default: null },
  transactionId: { type: String, default: null },
}, { _id: false });

const adminProfile = new Schema({
  phone: { type: String, required: true, match: /^[6-9]\d{9}$/ },
  hostSide: { type: String, enum: hostSides, required: true, default: 'JOINT' },
  isOnboarded: { type: Boolean, required: true, default: false },
  subscription: { type: subscription, required: true, default: () => ({}) },
}, { _id: false });

const membership = new Schema({
  weddingId: { type: Schema.Types.ObjectId, required: true, ref: 'Wedding' },
  role: { type: String, enum: weddingRoles, required: true },
  guestId: { type: Schema.Types.ObjectId, ref: 'Guest', default: null },
  isPhoneVerified: { type: Boolean, required: true, default: false },
  joinedAt: { type: Date, required: true, default: Date.now },
}, { _id: false });

export const userSchema = new Schema({
  googleId: { type: String, required: true, unique: true },
  email: { type: String, required: true, trim: true, lowercase: true, unique: true },
  name: { type: String, required: true, trim: true, minlength: 1, maxlength: 100 },
  avatarUrl: { type: String, default: null },
  ownedWeddingId: { type: Schema.Types.ObjectId, ref: 'Wedding', default: null },
  defaultWeddingId: { type: Schema.Types.ObjectId, ref: 'Wedding', default: null },
  adminProfile: { type: adminProfile, default: null },
  memberships: { type: [membership], required: true, default: [] },
  sessionEpoch: { type: String, default: '0' },
  lastLoginAt: { type: Date, required: true, default: Date.now },
}, { collection: 'users', timestamps: true, bufferCommands: false, autoCreate: false, autoIndex: false });

userSchema.index({ ownedWeddingId: 1 }, {
  unique: true,
  partialFilterExpression: { ownedWeddingId: { $type: 'objectId' } },
});
userSchema.index({ 'memberships.weddingId': 1, 'memberships.role': 1 });

export type UserRecord = InferSchemaType<typeof userSchema>;

export function toSessionAdminProfile(profile: NonNullable<UserRecord['adminProfile']>): AdminProfile {
  return {
    phone: profile.phone,
    hostSide: profile.hostSide,
    isOnboarded: profile.isOnboarded,
    subscription: {
      planStatus: profile.subscription.planStatus,
      amountPaid: profile.subscription.amountPaid,
      paidAt: profile.subscription.paidAt?.toISOString() ?? null,
      transactionId: profile.subscription.transactionId ?? null,
    },
  };
}
