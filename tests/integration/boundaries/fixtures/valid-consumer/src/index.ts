import { AppError, ERROR_CODES } from '@open-platform/errors';

export function notFound(): AppError {
  return new AppError(ERROR_CODES.NOT_FOUND, 'Not found.');
}
