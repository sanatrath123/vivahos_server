const errors = {
  VALIDATION_ERROR: { status: 400, message: 'Invalid request payload' },
  UNAUTHENTICATED: { status: 401, message: 'Authentication required' },
  FORBIDDEN_ROLE: { status: 403, message: 'Insufficient access to this wedding' },
  ALREADY_EXISTS: { status: 409, message: 'You already own a wedding workspace' },
  RESOURCE_NOT_FOUND: { status: 404, message: 'Resource not found' },
  RATE_LIMIT_EXCEEDED: { status: 429, message: 'Rate limit exceeded' },
  INTERNAL_SERVER_ERROR: { status: 500, message: 'Internal server error' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'VivahOS API dependencies are unavailable' },
} as const;

type ErrorCode = keyof typeof errors;
type ErrorDetail = { field: string; message: string };

export type ErrorResponse = {
  success: false;
  error: { code: ErrorCode; message: string; details?: ErrorDetail[] };
};

export class AppError extends Error {
  readonly isOperational = true;
  readonly statusCode: number;

  constructor(readonly code: ErrorCode, readonly details?: ErrorDetail[]) {
    super(errors[code].message);
    this.statusCode = errors[code].status;
  }
}
