import { mongo } from 'mongoose';
import { createClient } from 'redis';
import { z } from 'zod';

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
}).superRefine(({ NODE_ENV, FRONTEND_ORIGIN }, context) => {
  if (NODE_ENV === 'production' && !FRONTEND_ORIGIN?.startsWith('https://')) {
    context.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Expected an HTTPS origin' });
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
