// VIOLATION: reaches into another package through a relative path.
import { internalValue } from '../../other-package/src/internal.js';

export const value: number = internalValue;
