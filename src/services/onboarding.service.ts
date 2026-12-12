import { randomBytes } from 'node:crypto';
import type { IndexedRedisSessionStore } from '../config/session.store';
import type { createWeddingRepository } from '../models/wedding.repository';
import type { SessionUser } from '../types/auth';
import type { OnboardedWorkspace, OnboardingInput } from '../types/onboarding';
import { AppError } from '../utils/AppError.util';

function applyWorkspace(user: SessionUser, { weddingId, title, adminProfile }: OnboardedWorkspace): SessionUser {
  if (user.ownedWeddingId === weddingId && user.isOnboarded &&
      user.memberships.some((member) => member.weddingId === weddingId && member.role === 'ADMIN')) {
    return user;
  }

  return {
    ...user,
    ownedWeddingId: weddingId,
    defaultWeddingId: weddingId,
    activeWeddingId: weddingId,
    activeRole: 'ADMIN',
    isOnboarded: true,
    isPhoneVerified: true,
    assignedCeremonyIds: [],
    adminProfile,
    memberships: [
      ...user.memberships.filter((member) => member.weddingId !== weddingId),
      { weddingId, weddingTitle: title, role: 'ADMIN', guestId: null, isPhoneVerified: true, assignedCeremonyIds: [] },
    ],
  };
}

export function createOnboardingService(
  createWedding: ReturnType<typeof createWeddingRepository>,
  store: Pick<IndexedRedisSessionStore, 'updateUser'>,
  frontendOrigin?: string,
) {
  return async (userId: string, sessionId: string, input: OnboardingInput) => {
    if (!frontendOrigin) throw new Error('FRONTEND_ORIGIN is required for onboarding invite URLs');
    const slug = input.title.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64).replace(/-$/, '');
    const universalInviteCode = `${slug || 'wedding'}-${randomBytes(8).toString('hex')}`;
    const managerInviteToken = randomBytes(16).toString('hex');
    const result = await createWedding(userId, input, { universalInviteCode, managerInviteToken });
    const workspace = result.workspace;

    if (result.kind === 'existing') {
      if (workspace) {
        try {
          await store.updateUser(sessionId, userId, (user) => applyWorkspace(user, workspace));
        } catch {
          // Preserve the duplicate contract even if this retry cannot repair Redis.
          console.error('Onboarding session repair failed');
        }
      }
      throw new AppError('ALREADY_EXISTS');
    }

    try {
      await store.updateUser(sessionId, userId, (user) => applyWorkspace(user, result.workspace));
    } catch {
      // MongoDB has committed. A retry can reload the durable workspace.
      throw new Error('Onboarding committed but session refresh failed');
    }
    return {
      ...result.wedding,
      universalInviteUrl: new URL(`/invite/${result.wedding.universalInviteCode}`, frontendOrigin).href,
      managerInviteUrl: new URL(`/join/manager/${result.wedding.managerInviteToken}`, frontendOrigin).href,
    };
  };
}
