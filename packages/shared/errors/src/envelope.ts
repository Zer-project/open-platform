import { isAppError, type ErrorDetails } from './app-error.js';
import { ERROR_CODES } from './error-codes.js';

/**
 * The standard error body returned by every API endpoint.
 * Field names are snake_case on the wire, as in the API contract.
 */
export interface ErrorEnvelope {
  readonly error: {
    /** A platform code or a domain code. Always SCREAMING_SNAKE_CASE. */
    readonly code: string;
    readonly message: string;
    readonly request_id: string;
    readonly details: ErrorDetails;
  };
}

/** Message returned for any failure that is not an `AppError`. It never echoes the original. */
export const GENERIC_INTERNAL_MESSAGE = 'An unexpected error occurred.';

/**
 * Builds the client-facing envelope for any thrown value.
 *
 * Only `AppError` content reaches the client. Every other value, including plain `Error`s,
 * becomes `INTERNAL_ERROR` with a generic message so that internals never leak.
 */
export function toErrorEnvelope(error: unknown, requestId: string): ErrorEnvelope {
  if (isAppError(error)) {
    return {
      error: {
        code: error.code,
        message: error.message,
        request_id: requestId,
        details: error.details,
      },
    };
  }
  return {
    error: {
      code: ERROR_CODES.INTERNAL_ERROR,
      message: GENERIC_INTERNAL_MESSAGE,
      request_id: requestId,
      details: {},
    },
  };
}
