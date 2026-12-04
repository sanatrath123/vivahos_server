import type { GoogleIdentity, VerifyGoogleIdentity } from '../config/google-auth.config';
import type { AuthUser, SessionUser } from '../types/auth';

export type SaveGoogleUser = (identity: GoogleIdentity) => Promise<SessionUser>;

export function createAuthService(verifyIdentity: VerifyGoogleIdentity, saveGoogleUser: SaveGoogleUser) {
  return {
    async signIn(idToken: string) {
      const identity = await verifyIdentity(idToken);
      return saveGoogleUser(identity);
    },
  };
}

export function toAuthUser(user: SessionUser, includeAdminProfile = false): AuthUser {
  const { userId, email, name, avatarUrl, ownedWeddingId, defaultWeddingId, isOnboarded, memberships, adminProfile } = user;
  return {
    _id: userId,
    email,
    name,
    avatarUrl,
    ownedWeddingId,
    defaultWeddingId,
    isAdminOnboarded: isOnboarded,
    memberships: memberships.map(({ weddingId, weddingTitle, role, isPhoneVerified, assignedCeremonyIds }) => ({
      weddingId, weddingTitle, role, isPhoneVerified, assignedCeremonyIds,
    })),
    ...(includeAdminProfile && ownedWeddingId && adminProfile ? { adminProfile } : {}),
  };
}
