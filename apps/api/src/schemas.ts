import { invalidRequest } from './errors.js';

// JSON Schemas mirroring openapi.yaml. Ajv runs with removeAdditional=false and
// coerceTypes=false, so unknown fields and wrong types are rejected with 400.
// Rules the guide maps to 422 (amount range, participant list, dates) are
// checked in the handlers instead.

export const id = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,64}$' } as const;

export const noQuery = { type: 'object', additionalProperties: false, properties: {} } as const;

export const groupParams = {
  type: 'object',
  additionalProperties: false,
  required: ['groupId'],
  properties: { groupId: id },
} as const;

export const pageQuery = {
  limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
  cursor: { type: 'string', minLength: 1, maxLength: 512 },
} as const;

export const email = { type: 'string', format: 'email', maxLength: 254 } as const;
export const password = { type: 'string', minLength: 15, maxLength: 128 } as const;
export const displayName = { type: 'string', minLength: 1, maxLength: 60 } as const;

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return 20;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw invalidRequest('limit must be between 1 and 100.');
  return n;
}
