// VIOLATION: deep import into a workspace package instead of its public entry point.
// @ts-expect-error -- fixture: the package "exports" map also forbids this deep path.
import { AppError } from '@open-platform/errors/dist/app-error.js';

export const ErrorClass: unknown = AppError;
