import { describe, expect, it } from 'vitest';

import {
  AppError,
  ERROR_CODES,
  GENERIC_INTERNAL_MESSAGE,
  isAppError,
  toErrorEnvelope,
} from './index.js';

/** The brand `isAppError` looks for. Registered symbols are global, so tests can forge it. */
const BRAND = Symbol.for('open-platform.AppError');

/** An Error that carries the brand, with fields overridden by the test. */
function brandedError(fields: Record<string, unknown>): Error {
  return Object.assign(new Error('branded'), { [BRAND]: true }, fields);
}

describe('AppError', () => {
  it('carries code, message, and details', () => {
    const error = new AppError(ERROR_CODES.NOT_FOUND, 'Project not found.', {
      details: { project_id: 'p-1' },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.code).toBe('NOT_FOUND');
    expect(error.message).toBe('Project not found.');
    expect(error.details).toEqual({ project_id: 'p-1' });
  });

  it('defaults details to an empty object', () => {
    expect(new AppError(ERROR_CODES.CONFLICT, 'Conflict.').details).toEqual({});
  });

  it('freezes details and copies them from the caller', () => {
    const source = { field: 'slug' };
    const error = new AppError(ERROR_CODES.VALIDATION_FAILED, 'Invalid.', { details: source });

    expect(Object.isFrozen(error.details)).toBe(true);
    source.field = 'changed';
    expect(error.details).toEqual({ field: 'slug' });
  });

  it('preserves the cause for logging', () => {
    const cause = new Error('db connection reset');
    const error = new AppError(ERROR_CODES.INTERNAL_ERROR, 'Failed.', { cause });

    expect(error.cause).toBe(cause);
  });

  it('has no cause when none is given', () => {
    expect('cause' in new AppError(ERROR_CODES.INTERNAL_ERROR, 'Failed.')).toBe(false);
  });
});

describe('domain error codes', () => {
  // A domain module declares its own codes next to the code that raises them.
  const PLUGIN_ERROR_CODES = {
    PLUGIN_NOT_FOUND: 'PLUGIN_NOT_FOUND',
    PLUGIN_MANIFEST_INVALID: 'PLUGIN_MANIFEST_INVALID',
  } as const;

  it('are accepted by AppError and keep their literal type', () => {
    const error = new AppError(PLUGIN_ERROR_CODES.PLUGIN_NOT_FOUND, 'Plugin not found.');
    // Compile-time check: the code type is the literal, not widened to string or ErrorCode.
    const acceptsOnlyThisLiteral = (code: 'PLUGIN_NOT_FOUND'): string => code;

    expect(acceptsOnlyThisLiteral(error.code)).toBe('PLUGIN_NOT_FOUND');
    expect(isAppError(error)).toBe(true);
  });

  it('flow through the envelope unchanged', () => {
    const error = new AppError(PLUGIN_ERROR_CODES.PLUGIN_MANIFEST_INVALID, 'Manifest is invalid.');

    expect(toErrorEnvelope(error, 'req_d1').error.code).toBe('PLUGIN_MANIFEST_INVALID');
  });

  it('are not mistaken for platform codes by the type system', () => {
    const error = new AppError(PLUGIN_ERROR_CODES.PLUGIN_NOT_FOUND, 'Plugin not found.');
    // @ts-expect-error -- fixture: a domain error is not an AppError<ErrorCode>.
    const platform: AppError = error;

    expect(platform.code).toBe('PLUGIN_NOT_FOUND');
  });

  it.each([
    'not_found',
    'NotFound',
    'NOT-FOUND',
    'NOT__FOUND',
    '_NOT_FOUND',
    'NOT_FOUND_',
    '',
    '1BAD',
  ])('reject the malformed code %j at runtime', (code) => {
    expect(() => new AppError(code, 'Nope.')).toThrow(TypeError);
  });

  it('reject a code longer than 64 characters', () => {
    expect(() => new AppError('A'.repeat(65), 'Nope.')).toThrow(TypeError);
    expect(new AppError('A'.repeat(64), 'Fine.').code).toHaveLength(64);
  });

  it('reject a non-string code at compile time', () => {
    // @ts-expect-error -- a number is not a valid code type.
    expect(() => new AppError(42, 'Nope.')).toThrow(TypeError);
  });
});

describe('isAppError', () => {
  it('accepts AppError instances', () => {
    expect(isAppError(new AppError(ERROR_CODES.FORBIDDEN, 'No.'))).toBe(true);
  });

  it('rejects plain errors, lookalikes, and non-objects', () => {
    expect(isAppError(new Error('plain'))).toBe(false);
    expect(isAppError({ code: 'FORBIDDEN', message: 'No.', details: {} })).toBe(false);
    expect(isAppError(null)).toBe(false);
    expect(isAppError(undefined)).toBe(false);
    expect(isAppError('FORBIDDEN')).toBe(false);
  });

  it('rejects a bare object that only carries the brand', () => {
    expect(isAppError({ [BRAND]: true })).toBe(false);
  });

  it('rejects a deserialized lookalike even when every field is well-formed', () => {
    const parsed: unknown = JSON.parse('{"code":"FORBIDDEN","message":"No.","details":{}}');

    expect(isAppError({ ...(parsed as object), [BRAND]: true })).toBe(false);
  });

  it('rejects a branded Error without a code', () => {
    expect(isAppError(brandedError({ details: {} }))).toBe(false);
  });

  it('rejects a branded Error with a malformed or non-string code', () => {
    expect(isAppError(brandedError({ code: 'forbidden', details: {} }))).toBe(false);
    expect(isAppError(brandedError({ code: 403, details: {} }))).toBe(false);
  });

  it('rejects a branded Error with a non-string message', () => {
    expect(isAppError(brandedError({ code: 'FORBIDDEN', message: 42, details: {} }))).toBe(false);
  });

  it.each([undefined, null, 'x', 7, []])(
    'rejects a branded Error whose details is %j',
    (details) => {
      expect(isAppError(brandedError({ code: 'FORBIDDEN', details }))).toBe(false);
    },
  );
});

describe('toErrorEnvelope', () => {
  it('builds the standard envelope from an AppError', () => {
    const error = new AppError(ERROR_CODES.NOT_FOUND, 'The requested plugin was not found.', {
      details: { plugin_id: 'example.hello' },
    });

    expect(toErrorEnvelope(error, 'req_123456')).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'The requested plugin was not found.',
        request_id: 'req_123456',
        details: { plugin_id: 'example.hello' },
      },
    });
  });

  it('turns an unknown Error into a generic INTERNAL_ERROR without leaking it', () => {
    const leaky = new Error('password authentication failed for user "op_app"');
    const envelope = toErrorEnvelope(leaky, 'req_1');

    expect(envelope.error.code).toBe('INTERNAL_ERROR');
    expect(envelope.error.message).toBe(GENERIC_INTERNAL_MESSAGE);
    expect(envelope.error.details).toEqual({});
    expect(JSON.stringify(envelope)).not.toContain('password');
    expect(JSON.stringify(envelope)).not.toContain('op_app');
  });

  it('does not expose the cause of an AppError', () => {
    const error = new AppError(ERROR_CODES.INTERNAL_ERROR, 'Failed.', {
      cause: new Error('FAKE-SECRET-MARKER-do-not-leak'),
    });

    expect(JSON.stringify(toErrorEnvelope(error, 'req_2'))).not.toContain('FAKE-SECRET-MARKER');
  });

  it('handles thrown non-Error values', () => {
    expect(toErrorEnvelope('boom', 'req_3').error.code).toBe('INTERNAL_ERROR');
    expect(toErrorEnvelope(undefined, 'req_4').error.message).toBe(GENERIC_INTERNAL_MESSAGE);
  });

  it('never emits a malformed envelope for a forged or partial AppError', () => {
    // Regression: a bare branded object used to produce {"error":{"request_id":"..."}}.
    for (const forged of [{ [BRAND]: true }, brandedError({ details: {} })]) {
      const { error } = toErrorEnvelope(forged, 'req_5');

      expect(error.code).toBe('INTERNAL_ERROR');
      expect(error.message).toBe(GENERIC_INTERNAL_MESSAGE);
      expect(error.request_id).toBe('req_5');
      expect(error.details).toEqual({});
    }
  });
});
