export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const invalidRequest = (message = 'Fix the payload, cursor or required header.') =>
  new ApiError(400, 'INVALID_REQUEST', message);

export const unauthorized = (message = 'Sign in again or correct the credential.') =>
  new ApiError(401, 'INVALID_CREDENTIALS', message);

export const forbidden = (message = 'This action needs a privilege you do not have.') =>
  new ApiError(403, 'FORBIDDEN', message);

export const notFound = (message = 'The resource is not available.') => new ApiError(404, 'NOT_FOUND', message);

export type ConflictCode = 'STALE_VERSION' | 'DEBT_CHANGED' | 'NO_DEBT' | 'KEY_REUSED' | 'ALREADY_EXISTS';
export const conflict = (code: ConflictCode, message: string) => new ApiError(409, code, message);

export type ValidationCode = 'INVALID_PARTICIPANTS' | 'INVALID_AMOUNT' | 'INVALID_DATE' | 'INVALID_RANGE';
export const unprocessable = (code: ValidationCode, message: string) => new ApiError(422, code, message);

export const rateLimited = () => new ApiError(429, 'RATE_LIMITED', 'Wait before retrying.');

export const storageUnavailable = () =>
  new ApiError(503, 'STORAGE_UNAVAILABLE', 'Retry with the same key where supported.');
