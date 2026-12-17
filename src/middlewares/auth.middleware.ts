import type { RequestHandler } from 'express';
import type { WeddingRole } from '../types/auth';
import { AppError } from '../utils/AppError.util';

export const requireAuth: RequestHandler = (request, _response, next) => {
  if (!request.session?.user) return next(new AppError('UNAUTHENTICATED'));
  next();
};

export function requireWeddingRole(roles: readonly WeddingRole[]): RequestHandler {
  return (request, response, next) => {
    const user = request.session?.user;
    if (!user) return next(new AppError('UNAUTHENTICATED'));
    const membership = user.memberships.find(({ weddingId }) => weddingId === request.params.weddingId);
    if (!membership || !roles.includes(membership.role) ||
        (membership.role === 'GUEST' && !membership.isPhoneVerified)) {
      return next(new AppError('FORBIDDEN_ROLE'));
    }
    response.locals.weddingRole = membership.role;
    next();
  };
}

export function validateAuthOrigin(frontendOrigin?: string): RequestHandler {
  return (request, _response, next) => {
    const origin = request.get('Origin');
    if (origin && origin !== frontendOrigin) return next(new AppError('VALIDATION_ERROR'));
    next();
  };
}
