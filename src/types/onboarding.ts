import { z } from 'zod';
import { hostSides, type AdminProfile } from './auth';
import { weddingSettingsBody } from './wedding';

export const onboardingBody = weddingSettingsBody.extend({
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
