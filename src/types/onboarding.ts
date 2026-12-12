import { z } from 'zod';
import { hostSides, type AdminProfile } from './auth';

export const onboardingBody = z.object({
  brideName: z.string().trim().min(1).max(80),
  groomName: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(150),
  primaryDate: z.iso.datetime().pipe(z.coerce.date()),
  masterBudget: z.number().nonnegative(),
  adminPhone: z.string().regex(/^[6-9]\d{9}$/),
  hostSide: z.enum(hostSides),
});

export type OnboardingInput = z.output<typeof onboardingBody>;
export type OnboardedWorkspace = { weddingId: string; title: string; adminProfile: AdminProfile };
export type OnboardedWedding = {
  _id: string;
  title: string;
  brideName: string;
  groomName: string;
  primaryDate: string;
  masterBudget: number;
  universalInviteCode: string;
  managerInviteToken: string;
};
export type OnboardingResult =
  | { kind: 'created'; wedding: OnboardedWedding; workspace: OnboardedWorkspace }
  | { kind: 'existing'; workspace?: OnboardedWorkspace };
