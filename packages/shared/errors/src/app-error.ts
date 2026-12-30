import { isValidErrorCode, type ErrorCode } from './error-codes.js';

/** Structured, JSON-serializable context attached to an error. Never put secrets here. */
export type ErrorDetails = Readonly<Record<string, unknown>>;

export interface AppErrorOptions {
  readonly details?: ErrorDetails;
  /** The underlying error. Kept for logging and never sent to clients. */
  readonly cause?: unknown;
}

/**
 * Brand used by `isAppError`. A registered symbol keeps the check working when two copies of
 * this package end up loaded, where `instanceof` alone would fail.
 */
const APP_ERROR_BRAND = Symbol.for('open-platform.AppError');

/**
 * An error whose code and message are safe to show to API clients.
 *
 * The code type is generic so that domain modules can use their own codes (see
 * `error-codes.ts`). It defaults to the platform `ErrorCode`. Every code, whatever its type, is
 * checked at runtime to be SCREAMING_SNAKE_CASE, and the constructor throws a `TypeError`
 * otherwise, because a malformed code is a programming error that must not reach clients.
 *
 * `AppError` carries no transport concerns (no HTTP status). Mapping codes to statuses belongs
 * to the API layer.
 */
export class AppError<TCode extends string = ErrorCode> extends Error {
  readonly code: TCode;
  readonly details: ErrorDetails;
  readonly [APP_ERROR_BRAND] = true;

  constructor(code: TCode, message: string, options: AppErrorOptions = {}) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined);
    if (!isValidErrorCode(code)) {
      throw new TypeError(
        'Invalid error code: expected SCREAMING_SNAKE_CASE, at most 64 characters.',
      );
    }
    this.name = 'AppError';
    this.code = code;
    this.details = Object.freeze({ ...options.details });
  }
}

/**
 * Whether `value` is an `AppError` that is safe to turn into a client-facing response.
 *
 * It requires a real `Error` carrying the brand and a well-formed `code`, `message`, and
 * `details`. Objects that merely carry the brand, such as deserialized JSON or partial
 * lookalikes, are rejected.
 *
 * This is a consistency check, not a security boundary: the brand is a registered symbol, so
 * any code running in the same process can still build a passing object. In-process code is
 * trusted by design. Untrusted code (plugins) must never run in this process.
 */
export function isAppError(value: unknown): value is AppError<string> {
  if (!(value instanceof Error) || !(APP_ERROR_BRAND in value)) {
    return false;
  }
  const candidate = value as { code?: unknown; message?: unknown; details?: unknown };
  return (
    isValidErrorCode(candidate.code) &&
    typeof candidate.message === 'string' &&
    typeof candidate.details === 'object' &&
    candidate.details !== null &&
    !Array.isArray(candidate.details)
  );
}
