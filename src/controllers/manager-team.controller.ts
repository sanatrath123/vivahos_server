import type { RequestHandler } from 'express';
import type { createManagerTeamService } from '../services/manager-team.service';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

const objectId = /^[0-9a-f]{24}$/i;
export const validateManagerTeamIds: RequestHandler = (request, _response, next) => {
  for (const parameter of ['weddingId', 'managerId'] as const) {
    const value = request.params[parameter];
    if (parameter === 'managerId' && value === undefined) continue;
    if (typeof value !== 'string' || !objectId.test(value)) return next(new AppError('VALIDATION_ERROR'));
    request.params[parameter] = value.toLowerCase();
  }
  next();
};

type Service = ReturnType<typeof createManagerTeamService>;
type Params = { weddingId: string; managerId: string };
type Success<T> = { success: true; message: string; data: T };

export function createManagerTeamController(service: Service) {
  return {
    list: asyncHandler<Params, Success<Awaited<ReturnType<Service['list']>>>>(async (request, response) => {
      const adminId = request.session?.user?.userId;
      if (!adminId) throw new AppError('UNAUTHENTICATED');
      const data = await service.list(request.params.weddingId, adminId);
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Managers fetched successfully', data });
    }),
    resetInvite: asyncHandler<Params, Success<Awaited<ReturnType<Service['resetInvite']>>>>(async (request, response) => {
      const adminId = request.session?.user?.userId;
      if (!adminId) throw new AppError('UNAUTHENTICATED');
      const data = await service.resetInvite(request.params.weddingId, adminId);
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Manager invitation link reset successfully', data });
    }),
    remove: asyncHandler<Params, Success<Awaited<ReturnType<Service['remove']>>>>(async (request, response) => {
      const adminId = request.session?.user?.userId;
      if (!adminId) throw new AppError('UNAUTHENTICATED');
      const data = await service.remove(request.params.weddingId, adminId, request.params.managerId);
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Manager removed and active sessions terminated', data });
    }),
  };
}
