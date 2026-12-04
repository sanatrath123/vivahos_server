import cookieParser from 'cookie-parser';
import type { Request, RequestHandler } from 'express';
import session from 'express-session';
import { IndexedRedisSessionStore, SESSION_TTL_SECONDS } from '../config/session.store';
import { LOCAL_AUTH_FRONTEND_ORIGIN } from '../types/auth';

export const SESSION_COOKIE_NAME = 'vivahos.sid';
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

export function createSessionMiddleware(store: IndexedRedisSessionStore, options: {
  secret: string;
  domain?: string;
  frontendOrigin?: string;
  allowLocalHttp?: boolean;
}) {
  const { secret, domain, frontendOrigin, allowLocalHttp } = options;
  const isLocalHttp = (request: Request) => Boolean(
    allowLocalHttp && !request.secure && frontendOrigin === LOCAL_AUTH_FRONTEND_ORIGIN &&
    request.get('Origin') === LOCAL_AUTH_FRONTEND_ORIGIN &&
    loopbackAddresses.has(request.socket.remoteAddress ?? '') &&
    loopbackHost.test(request.get('Host') ?? ''),
  );
  const canUseSession = (request: Request) => request.secure || isLocalHttp(request);
  const cookieOptions = (request: Request) => {
    const local = isLocalHttp(request);
    return { httpOnly: true, secure: !local, sameSite: 'lax', path: '/', domain: local ? undefined : domain } as const;
  };
  const parseCookie = cookieParser(secret);
  const loadSession = session({
    name: SESSION_COOKIE_NAME,
    secret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: (request) => ({ ...cookieOptions(request), maxAge: SESSION_TTL_SECONDS * 1_000 }),
  });

  const load: (forVerifiedSignIn: boolean) => RequestHandler = (forVerifiedSignIn) => (request, response, next) => {
    if (!canUseSession(request)) return next();
    parseCookie(request, response, (error?: unknown) => {
      if (error) return next(error);
      loadSession(request, response, (loadError?: unknown) => {
        if (loadError) return next(loadError);
        // Only a verified sign-in may load an old session on a different
        // transport, so the controller can replace it with a fresh session.
        if (!forVerifiedSignIn && request.session?.user &&
            request.session.cookie.secure !== cookieOptions(request).secure) {
          delete (request as Partial<Request>).session;
        }
        next();
      });
    });
  };
  return { middleware: load(false), loadForVerifiedSignIn: load(true), cookieOptions, canUseSession };
}
