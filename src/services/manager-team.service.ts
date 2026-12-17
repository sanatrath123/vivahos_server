import { randomBytes } from 'node:crypto';
import type { IndexedRedisSessionStore } from '../config/session.store';
import type { createManagerTeamRepository } from '../models/manager-team.repository';

export function createManagerTeamService(
  repository: ReturnType<typeof createManagerTeamRepository>,
  store: Pick<IndexedRedisSessionStore, 'beginManagerRevocation' | 'finishManagerRevocation' | 'pendingManagerRevocations'>,
  frontendOrigin?: string,
) {
  function inviteOrigin() {
    if (!frontendOrigin) throw new Error('FRONTEND_ORIGIN is required for Manager invite URLs');
    return frontendOrigin;
  }

  function invite(managerInviteToken: string, origin: string) {
    return {
      managerInviteToken,
      managerInviteUrl: new URL(`/join/manager/${managerInviteToken}`, origin).href,
    };
  }

  return {
    async list(weddingId: string, adminId: string) {
      const origin = inviteOrigin();
      const { managerInviteToken, managers } = await repository.list(weddingId, adminId);
      // This reads the roster under the Admin's database ownership check first.
      // Only a matching MongoDB epoch proves a removal committed. A fence for
      // an in-flight DELETE must stay intact even if the Admin reloads.
      const pending = await store.pendingManagerRevocations(weddingId);
      for (const { userId, epoch } of await repository.committedRevocations(pending)) {
        await store.finishManagerRevocation(userId, weddingId, epoch, true);
      }
      return { ...invite(managerInviteToken, origin), managers };
    },
    async resetInvite(weddingId: string, adminId: string) {
      const origin = inviteOrigin();
      const token = await repository.resetInvite(weddingId, adminId, randomBytes(16).toString('hex'));
      return invite(token, origin);
    },
    async remove(weddingId: string, adminId: string, managerId: string) {
      const state = await repository.removalState(weddingId, adminId, managerId);
      const revocation = await store.beginManagerRevocation(managerId, weddingId, state.epoch, state.isMember);
      if (!revocation.completed) {
        // Keep the fence through a failed or indeterminate commit. A retry by
        // this wedding's Admin can resume safely using the same epoch.
        await repository.remove(weddingId, adminId, managerId, revocation.epoch);
        await store.finishManagerRevocation(managerId, weddingId, revocation.epoch);
      }
      return { removedManagerId: managerId };
    },
  };
}
