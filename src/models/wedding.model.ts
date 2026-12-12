import { Schema, type InferSchemaType } from 'mongoose';

export const weddingSchema = new Schema({
  adminId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  brideName: { type: String, trim: true, required: true, maxlength: 80 },
  groomName: { type: String, trim: true, required: true, maxlength: 80 },
  title: { type: String, trim: true, required: true, maxlength: 150 },
  primaryDate: { type: Date, required: true },
  masterBudget: { type: Number, required: true, min: 0 },
  managerIds: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], required: true, default: [] },
  managerInviteToken: { type: String, required: true, unique: true, match: /^[a-f0-9]{32}$/ },
  universalInviteCode: { type: String, required: true, unique: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ },
  youtubeLiveUrl: { type: String, default: null },
  totalStorageUsedBytes: {
    type: Number, required: true, default: 0, min: 0, validate: Number.isInteger,
  },
}, { collection: 'weddings', timestamps: true, bufferCommands: false, autoCreate: false, autoIndex: false });

export type WeddingRecord = InferSchemaType<typeof weddingSchema>;
