import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, type ErrorResponse } from '../utils/AppError.util';

const jsonParserErrors = new Set([
  'entity.parse.failed',
  'entity.too.large',
  'charset.unsupported',
  'encoding.unsupported',
  'request.aborted',
  'request.size.invalid',
]);

function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof ZodError) {
    return new AppError('VALIDATION_ERROR', error.issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      message: 'Invalid value',
    })));
  }
  if (error instanceof Error && 'type' in error && typeof error.type === 'string' &&
      jsonParserErrors.has(error.type)) {
    return new AppError('VALIDATION_ERROR');
  }

  console.error('Unexpected API request error');
  return new AppError('INTERNAL_SERVER_ERROR');
}

export const globalErrorHandler: ErrorRequestHandler<unknown, ErrorResponse> =
  (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(new Error('API response failed after headers were sent'));
      return;
    }

    const { statusCode, code, message, details } = normalizeError(error);
    response.status(statusCode).json({ success: false, error: { code, message, details } });
  };
