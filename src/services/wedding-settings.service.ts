import type {
  createWeddingSettingsRepository, StoredAdminWedding, StoredMemberWedding,
} from '../models/wedding-settings.repository';
import type { WeddingRole } from '../types/auth';
import type { AdminWeddingDetails, WeddingDetails, WeddingPatch } from '../types/wedding';
import { AppError } from '../utils/AppError.util';

function youtubeEmbedUrl(raw: string | null) {
  if (!raw) return null;
  let source: URL;
  try {
    source = new URL(raw);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(source.protocol)) return null;

  let id: string | null = null;
  if (source.hostname === 'youtu.be') {
    id = source.pathname.slice(1);
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(source.hostname)) {
    id = source.pathname === '/watch' ? source.searchParams.get('v') :
      /^\/(?:live|embed)\/([^/]+)$/.exec(source.pathname)?.[1] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/embed/${id}` : null;
}

function memberDetails(row: StoredMemberWedding, frontendOrigin: string) {
  const youtubeEmbed = youtubeEmbedUrl(row.youtubeLiveUrl ?? null);
  return {
    _id: row._id.toHexString(),
    title: row.title,
    brideName: row.brideName,
    groomName: row.groomName,
    primaryDate: row.primaryDate.toISOString(),
    universalInviteCode: row.universalInviteCode,
    universalInviteUrl: new URL(`/invite/${row.universalInviteCode}`, frontendOrigin).href,
    youtubeLiveUrl: youtubeEmbed ? row.youtubeLiveUrl ?? null : null,
    youtubeEmbedUrl: youtubeEmbed,
  };
}

function adminDetails(row: StoredAdminWedding, frontendOrigin: string): AdminWeddingDetails {
  return {
    ...memberDetails(row, frontendOrigin),
    masterBudget: row.masterBudget,
    managerInviteToken: row.managerInviteToken,
    managerInviteUrl: new URL(`/join/manager/${row.managerInviteToken}`, frontendOrigin).href,
    totalStorageUsedBytes: row.totalStorageUsedBytes,
    myRole: 'ADMIN',
  };
}

type Caller = { userId: string; role: WeddingRole };

export function createWeddingSettingsService(
  repository: ReturnType<typeof createWeddingSettingsRepository>,
  invalidateCeremonies: (weddingId: string) => Promise<unknown>,
  frontendOrigin?: string,
) {
  return {
    async get(weddingId: string, { userId, role }: Caller): Promise<WeddingDetails> {
      if (!frontendOrigin) throw new Error('FRONTEND_ORIGIN is required for wedding invite URLs');
      if (role === 'ADMIN') {
        const row = await repository.findForAdmin(weddingId, userId);
        if (!row) throw new AppError('RESOURCE_NOT_FOUND');
        return adminDetails(row, frontendOrigin);
      }
      const row = await repository.findForMember(weddingId);
      if (!row) throw new AppError('RESOURCE_NOT_FOUND');
      return { ...memberDetails(row, frontendOrigin), myRole: role };
    },
    async patch(weddingId: string, adminId: string, changes: WeddingPatch): Promise<AdminWeddingDetails> {
      if (!frontendOrigin) throw new Error('FRONTEND_ORIGIN is required for wedding invite URLs');
      const row = await repository.updateForAdmin(weddingId, adminId, changes);
      if (!row) throw new AppError('RESOURCE_NOT_FOUND');
      try {
        await invalidateCeremonies(weddingId);
      } catch {
        console.error('Wedding settings saved but ceremony cache invalidation failed');
      }
      return adminDetails(row, frontendOrigin);
    },
  };
}
