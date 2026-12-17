import type { Request, RequestHandler, Response } from 'express';
import type { createWeddingSettingsService } from '../services/wedding-settings.service';
import type { WeddingRole } from '../types/auth';
import { weddingIdParam, weddingPatchBody, type WeddingDetails } from '../types/wedding';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

type WeddingParams = { weddingId: string };
type WeddingLocals = { weddingRole: WeddingRole };
type WeddingResponse = { success: true; message: string; data: WeddingDetails };
type WeddingRequest = Request<WeddingParams, WeddingResponse, unknown, Request['query'], WeddingLocals>;

export const validateWeddingId: RequestHandler<WeddingParams> = (request, _response, next) => {
  const result = weddingIdParam.safeParse(request.params.weddingId);
  if (!result.success) return next(new AppError('VALIDATION_ERROR', [{ field: 'weddingId', message: 'Invalid value' }]));
  request.params.weddingId = result.data;
  next();
};

function sessionUserId(request: WeddingRequest) {
  const userId = request.session?.user?.userId;
  if (!userId) throw new AppError('UNAUTHENTICATED');
  return userId;
}

export function createWeddingSettingsController(service: ReturnType<typeof createWeddingSettingsService>) {
  return {
    get: asyncHandler(async (request: WeddingRequest, response: Response<WeddingResponse, WeddingLocals>) => {
      const data = await service.get(request.params.weddingId, {
        userId: sessionUserId(request), role: response.locals.weddingRole,
      });
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Wedding details fetched', data });
    }),
    patch: asyncHandler(async (request: WeddingRequest, response: Response<WeddingResponse, WeddingLocals>) => {
      if (!request.is('application/json')) throw new AppError('VALIDATION_ERROR');
      const changes = weddingPatchBody.parse(request.body);
      const data = await service.patch(request.params.weddingId, sessionUserId(request), changes);
      response.set('Cache-Control', 'no-store').json({ success: true, message: 'Wedding settings updated', data });
    }),
  };
}
