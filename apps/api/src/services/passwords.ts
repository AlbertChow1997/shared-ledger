import { hash, verify } from '@node-rs/argon2';

// OWASP baseline for Argon2id: 19 MiB, 2 iterations, parallelism 1.
// @node-rs/argon2 defaults to Argon2id and generates a fresh random salt per hash.
const PARAMS = { memoryCost: 19 * 1024, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, PARAMS);
}

export async function verifyPassword(encoded: string, password: string): Promise<boolean> {
  try {
    return await verify(encoded, password);
  } catch {
    return false;
  }
}

/** True when the stored hash was made with different parameters and should be upgraded. */
export function needsRehash(encoded: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(encoded);
  return !m || Number(m[1]) !== PARAMS.memoryCost || Number(m[2]) !== PARAMS.timeCost || Number(m[3]) !== PARAMS.parallelism;
}

let dummyHash: Promise<string> | undefined;

/** Spends the same work as a real check so unknown accounts are not revealed by timing. */
export async function burnVerify(password: string): Promise<false> {
  dummyHash ??= hashPassword('placeholder-password-for-timing');
  await verifyPassword(await dummyHash, password);
  return false;
}
