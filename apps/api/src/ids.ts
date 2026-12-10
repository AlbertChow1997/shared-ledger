import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ObjectId } from 'mongodb';

/**
 * Opaque, time-ordered ID such as `u_6758...`. Within one process, IDs sort in
 * creation order, so the extra cent of a split goes to the earliest member.
 */
export function newId(prefix: string): string {
  return `${prefix}_${new ObjectId().toHexString()}`;
}

/** A random 256-bit secret, URL-safe. Used for sessions and invitations. */
export function newSecretToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Constant-time comparison of two secrets of any length. */
export function secretEquals(a: string, b: string): boolean {
  const da = createHash('sha256').update(a, 'utf8').digest();
  const db = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(da, db);
}

export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
