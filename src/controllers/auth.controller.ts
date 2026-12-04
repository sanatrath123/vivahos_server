import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { IndexedRedisSessionStore } from '../config/session.store';
import { SESSION_COOKIE_NAME } from '../middlewares/session.middleware';
import { toAuthUser, type createAuthService } from '../services/auth.service';
import type { AuthUser, SessionUser } from '../types/auth';
import { AppError } from '../utils/AppError.util';
import { asyncHandler } from '../utils/asyncHandler.util';

const googleBody = z.object({ idToken: z.string().trim().min(1).max(16_384) });
type GoogleResponse = { success: true; message: string; data: { user: AuthUser } };
type LogoutResponse = { success: true; message: string; data: null };
type AuthLocals = { verifiedUser: SessionUser };
type SignInRequest = Request<Request['params'], GoogleResponse, unknown, Request['query'], AuthLocals>;
type Operation = (callback: (error?: unknown) => void) => void;

function sessionOperation(operation: Operation) {
  return new Promise<void>((resolve, reject) => operation((error) => error ? reject(error) : resolve()));
}

function getSessionUser(request: Request) {
  const user = request.session?.user;
  if (!user) throw new AppError('UNAUTHENTICATED');
  return user;
}

export function createAuthController(
  auth: ReturnType<typeof createAuthService>,
  store: IndexedRedisSessionStore,
  cookieOptions: (request: Request) => CookieOptions,
  canUseSession: (request: Request) => boolean,
) {
  return {
    prepareSignIn: asyncHandler(async (
      request: SignInRequest,
      response: Response<GoogleResponse, AuthLocals>,
      next: NextFunction,
    ) => {
      if (!canUseSession(request) || !request.is('application/json')) throw new AppError('VALIDATION_ERROR');
      const { idToken } = googleBody.parse(request.body);
      response.locals.verifiedUser = await auth.signIn(idToken);
      next();
    }),

    completeSignIn: asyncHandler(async (request: SignInRequest, response: Response<GoogleResponse, AuthLocals>) => {
      const user = response.locals.verifiedUser;
      if (!request.session) throw new AppError('UNAUTHENTICATED');
      try {
        if (request.session.user) {
          await sessionOperation((callback) => request.session.regenerate(callback));
        }
        request.session.user = user;
        store.allowCreation(request.session);
        await sessionOperation((callback) => request.session.save(callback));
      } catch (error) {
        // Do not allow Express to emit or retry a session whose save failed.
        delete (request as Partial<Request>).session;
        throw error;
      }
      response.json({ success: true, message: 'Authenticated successfully', data: { user: toAuthUser(user) } });
    }),

    me: (request: Request, response: Response<GoogleResponse>) => {
      response.json({
        success: true, message: 'Session hydrated successfully',
        data: { user: toAuthUser(getSessionUser(request), true) },
      });
    },

    logout: asyncHandler(async (request: Request, response: Response<LogoutResponse>) => {
      const { userId } = getSessionUser(request);
      delete (request as Partial<Request>).session;
      await store.revoke(request.sessionID, userId);
      response.clearCookie(SESSION_COOKIE_NAME, cookieOptions(request));
      response.json({ success: true, message: 'Logged out successfully', data: null });
    }),
  };
}
