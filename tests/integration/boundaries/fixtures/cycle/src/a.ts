// VIOLATION: a.ts and b.ts import each other.
import { b } from './b.js';

export function a(): string {
  return `a${b.name}`;
}
