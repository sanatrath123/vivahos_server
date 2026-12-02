import type { RequestHandler } from 'express';

export function asyncHandler<Params, ResponseBody>(
  handler: RequestHandler<Params, ResponseBody>,
): RequestHandler<Params, ResponseBody> {
  return async (request, response, next) => {
    try {
      await handler(request, response, next);
    } catch (error) {
      next(error);
    }
  };
}
