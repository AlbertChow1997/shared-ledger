import { createHmac, timingSafeEqual } from 'node:crypto';
import { invalidRequest } from '../errors.js';

/**
 * Opaque, tamper-evident cursor: base64url(JSON) + "." + HMAC. The payload
 * carries the caller, resource, filters and the snapshot upper bound so a
 * cursor cannot be replayed by someone else or with different filters.
 */
export function encodeCursor(payload: object, secret: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${mac(body, secret)}`;
}

export function decodeCursor<T extends object>(cursor: string, secret: Buffer): T {
  const dot = cursor.indexOf('.');
  if (dot <= 0) throw invalidRequest('The cursor is not valid.');
  const body = cursor.slice(0, dot);
  const given = Buffer.from(cursor.slice(dot + 1), 'base64url');
  const expected = Buffer.from(mac(body, secret), 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    throw invalidRequest('The cursor is not valid.');
  }
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
  } catch {
    throw invalidRequest('The cursor is not valid.');
  }
}

function mac(body: string, secret: Buffer): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}
