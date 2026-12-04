import type { RequestHandler } from 'express';

export function asyncHandler<Params, ResponseBody, Body = unknown, Query = unknown,
  Locals extends Record<string, unknown> = Record<string, unknown>>(
  handler: RequestHandler<Params, ResponseBody, Body, Query, Locals>,
): RequestHandler<Params, ResponseBody, Body, Query, Locals> {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch (error) {
      next(error);
    }
  };
}
