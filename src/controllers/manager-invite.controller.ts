import { z } from 'zod';
import type { createManagerInviteService } from '../services/manager-invite.service';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

type Service = ReturnType<typeof createManagerInviteService>;
type Params = { managerInviteToken: string };
type Success<T> = { success: true; message: string; data: T };
const managerToken = z.string().regex(/^[0-9a-f]{32}$/);

function validatedToken(token: string) {
  const parsed = managerToken.safeParse(token);
  if (!parsed.success) throw new AppError('RESOURCE_NOT_FOUND');
  return parsed.data;
}

export function createManagerInviteController(service: Service) {
  return {
    preview: asyncHandler<Params, Success<Awaited<ReturnType<Service['preview']>>>>(async (request, response) => {
      const data = await service.preview(validatedToken(request.params.managerInviteToken));
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Manager invitation valid', data });
    }),
    claim: asyncHandler<Params, Success<Awaited<ReturnType<Service['claim']>>>>(async (request, response) => {
      const user = request.session?.user;
      if (!user) throw new AppError('UNAUTHENTICATED');
      const data = await service.claim(validatedToken(request.params.managerInviteToken), user.userId,
        request.sessionID, user.sessionEpoch ?? '0');
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'You have joined the wedding as a Manager', data });
    }),
  };
}
