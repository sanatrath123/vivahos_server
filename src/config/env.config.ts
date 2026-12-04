import { mongo } from 'mongoose';
import { createClient } from 'redis';
import { z } from 'zod';
import { LOCAL_AUTH_FRONTEND_ORIGIN } from '../types/auth';

function validMongoUri(uri: string) {
  try {
    new mongo.MongoClient(uri);
    return true;
  } catch {
    return false;
  }
}

function validRedisUrl(value: string) {
  try {
    const url = new URL(value);
    if (!url.hostname || url.hash || url.search || !/^\/(?:\d+)?$|^$/.test(url.pathname)) {
      return false;
    }
    createClient({ url: value });
    return true;
  } catch {
    return false;
  }
}

const httpOrigin = z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value);

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']),
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)),
  MONGODB_URI: z.string().trim().min(1).refine(validMongoUri),
  REDIS_URL: z.string().trim().min(1).refine(validRedisUrl),
  FRONTEND_ORIGIN: z.preprocess((value) => value === '' ? undefined : value, httpOrigin.optional()),
  GOOGLE_CLIENT_ID: z.string().trim().regex(/^[\w-]+\.apps\.googleusercontent\.com$/),
  SESSION_SECRET: z.string().refine((value) => value.trim() === value && Buffer.byteLength(value) >= 32),
  SESSION_COOKIE_DOMAIN: z.preprocess(
    (value) => value === '' ? undefined : value,
    z.string().trim().toLowerCase()
      .regex(/^\.?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/)
      .transform((value) => value.startsWith('.') ? value : `.${value}`)
      .optional(),
  ),
}).superRefine(({ NODE_ENV, FRONTEND_ORIGIN, SESSION_COOKIE_DOMAIN }, context) => {
  if (NODE_ENV === 'production' && !FRONTEND_ORIGIN?.startsWith('https://')) {
    context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Expected an HTTPS origin' });
  }
  if (NODE_ENV === 'production' && !SESSION_COOKIE_DOMAIN) {
    context.addIssue({ code: 'custom', path: ['SESSION_COOKIE_DOMAIN'], message: 'Expected a shared parent domain' });
  }
  const usesLocalAuth = NODE_ENV === 'development' && FRONTEND_ORIGIN === LOCAL_AUTH_FRONTEND_ORIGIN;
  if (!usesLocalAuth && FRONTEND_ORIGIN && SESSION_COOKIE_DOMAIN) {
    const frontendHost = new URL(FRONTEND_ORIGIN).hostname;
    if (frontendHost !== SESSION_COOKIE_DOMAIN.slice(1) && !frontendHost.endsWith(SESSION_COOKIE_DOMAIN)) {
      context.addIssue({ code: 'custom', path: ['SESSION_COOKIE_DOMAIN'], message: 'Expected a parent of the frontend origin' });
    }
  }
});

export function loadEnvironment(environment: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    const invalidKeys = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid server environment: ${invalidKeys.join(', ')}`);
  }

  return result.data;
}
