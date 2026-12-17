import type { IndexedRedisSessionStore } from '../config/session.store';
import type { createManagerInviteRepository } from '../models/manager-invite.repository';

export function createManagerInviteService(
  repository: ReturnType<typeof createManagerInviteRepository>,
  sessions: Pick<IndexedRedisSessionStore, 'updateUser'>,
) {
  return {
    preview: repository.preview,
    async claim(token: string, userId: string, sessionId: string, sessionEpoch: string) {
      const { weddingId, title, assignedCeremonyIds } = await repository.claim(token, userId, sessionEpoch);
      await sessions.updateUser(sessionId, userId, (user) => ({
        ...user, activeWeddingId: weddingId, activeRole: 'MANAGER', isPhoneVerified: true, assignedCeremonyIds,
        memberships: [
          ...user.memberships.filter((member) => member.weddingId !== weddingId),
          { weddingId, weddingTitle: title, role: 'MANAGER', guestId: null, isPhoneVerified: true, assignedCeremonyIds },
        ],
      }));
      return { weddingId, role: 'MANAGER' as const, assignedCeremonyIds };
    },
  };
}
