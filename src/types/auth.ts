export const LOCAL_AUTH_FRONTEND_ORIGIN = 'http://localhost:5173';
export const weddingRoles = ['ADMIN', 'MANAGER', 'GUEST'] as const;
export const hostSides = ['BRIDE_SIDE', 'GROOM_SIDE', 'JOINT'] as const;
export const planStatuses = ['FREE_V1', 'PRO_PAID'] as const;

export type WeddingRole = typeof weddingRoles[number];

export type SessionMembership = {
  weddingId: string;
  weddingTitle: string;
  role: WeddingRole;
  guestId: string | null;
  isPhoneVerified: boolean;
  assignedCeremonyIds: string[];
};

export type AdminProfile = {
  phone: string;
  hostSide: typeof hostSides[number];
  isOnboarded: boolean;
  subscription: {
    planStatus: typeof planStatuses[number];
    amountPaid: number;
    paidAt: string | null;
    transactionId: string | null;
  };
};

export type SessionUser = {
  userId: string;
  sessionEpoch?: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  ownedWeddingId: string | null;
  defaultWeddingId: string | null;
  adminProfile: AdminProfile | null;
  activeWeddingId: string | null;
  activeRole: WeddingRole | null;
  assignedCeremonyIds: string[];
  isPhoneVerified: boolean;
  isOnboarded: boolean;
  memberships: SessionMembership[];
};

export type AuthUser = {
  _id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  ownedWeddingId: string | null;
  defaultWeddingId: string | null;
  isAdminOnboarded: boolean;
  memberships: Omit<SessionMembership, 'guestId'>[];
  adminProfile?: AdminProfile;
};

declare module 'express-session' {
  interface SessionData {
    user?: SessionUser;
  }
}
