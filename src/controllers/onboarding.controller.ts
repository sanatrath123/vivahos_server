import type { Request, Response } from 'express';
import type { createOnboardingService } from '../services/onboarding.service';
import { onboardingBody } from '../types/onboarding';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

type Onboard = ReturnType<typeof createOnboardingService>;
type OnboardingResponse = {
  success: true;
  message: string;
  data: { wedding: Awaited<ReturnType<Onboard>> };
};

export function createOnboardingController(onboard: Onboard) {
  return asyncHandler(async (request: Request, response: Response<OnboardingResponse>) => {
    if (!request.is('application/json')) throw new AppError('VALIDATION_ERROR');
    const userId = request.session?.user?.userId;
    if (!userId) throw new AppError('UNAUTHENTICATED');
    const wedding = await onboard(userId, request.sessionID, onboardingBody.parse(request.body));
    response.set('Cache-Control', 'no-store').status(201)
      .json({ success: true, message: 'Wedding workspace created successfully', data: { wedding } });
  });
}
