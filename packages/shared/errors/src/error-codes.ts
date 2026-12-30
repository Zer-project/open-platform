/**
 * Platform-wide error codes.
 *
 * Codes are part of the public API contract: they are stable and documented, while
 * messages may change freely. Never rename or reuse a code. Add new codes, and
 * deprecate old ones with a documented migration path.
 *
 * Only generic codes live here. A domain module declares its own codes next to the code that
 * raises them, as a separate `as const` object, and `AppError` accepts them without any change
 * to this package:
 *
 * ```ts
 * export const PLUGIN_ERROR_CODES = {
 *   PLUGIN_NOT_FOUND: 'PLUGIN_NOT_FOUND',
 * } as const;
 *
 * throw new AppError(PLUGIN_ERROR_CODES.PLUGIN_NOT_FOUND, 'Plugin not found.');
 * ```
 *
 * Domain codes must be prefixed with the module name so they stay unique platform-wide.
 * Uniqueness across modules is a convention for now and is not enforced by tooling.
 */
export const ERROR_CODES = {
  /** An unexpected failure. The message sent to clients is always generic. */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** Request input failed validation. */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** The caller is not authenticated. */
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  /** The caller is authenticated but not allowed to do this. */
  FORBIDDEN: 'FORBIDDEN',
  /** The resource does not exist, or is not visible to the caller. */
  NOT_FOUND: 'NOT_FOUND',
  /** The request conflicts with the current state of a resource. */
  CONFLICT: 'CONFLICT',
  /** The caller exceeded a rate limit. */
  RATE_LIMITED: 'RATE_LIMITED',
} as const;

/** The generic platform codes. Domain modules define their own codes (see above). */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Maximum length of any error code, platform or domain. */
const MAX_ERROR_CODE_LENGTH = 64;

/** SCREAMING_SNAKE_CASE: letters and digits in groups separated by single underscores. */
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/**
 * Whether `value` is a well-formed error code. Used at runtime to reject malformed codes
 * (the type system cannot express this for an open set of domain codes).
 */
export function isValidErrorCode(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ERROR_CODE_LENGTH &&
    ERROR_CODE_PATTERN.test(value)
  );
}
