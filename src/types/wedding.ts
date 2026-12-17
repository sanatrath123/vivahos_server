import { z } from 'zod';
import type { WeddingRole } from './auth';

export const weddingSettingsBody = z.object({
  brideName: z.string().trim().min(1).max(80),
  groomName: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(150),
  primaryDate: z.iso.datetime().pipe(z.coerce.date()),
  masterBudget: z.number().nonnegative(),
});

export const weddingPatchBody = weddingSettingsBody.partial()
  .refine((changes) => Object.keys(changes).length > 0);
export const weddingIdParam = z.string().regex(/^[a-f0-9]{24}$/i).transform((id) => id.toLowerCase());
export type WeddingPatch = z.output<typeof weddingPatchBody>;

type WeddingDetailsBase = {
  _id: string;
  title: string;
  brideName: string;
  groomName: string;
  primaryDate: string;
  universalInviteCode: string;
  universalInviteUrl: string;
  youtubeLiveUrl: string | null;
  youtubeEmbedUrl: string | null;
};

export type MemberWeddingDetails = WeddingDetailsBase & { myRole: Exclude<WeddingRole, 'ADMIN'> };
export type AdminWeddingDetails = WeddingDetailsBase & {
  masterBudget: number;
  managerInviteToken: string;
  managerInviteUrl: string;
  totalStorageUsedBytes: number;
  myRole: 'ADMIN';
};
export type WeddingDetails = MemberWeddingDetails | AdminWeddingDetails;
