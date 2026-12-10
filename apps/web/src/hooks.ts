import { useRef } from 'react';
import { newKey } from './api';

/**
 * One Idempotency-Key per intended action. The same payload (fingerprint)
 * keeps its key so a retry after a network failure is replayed, not duplicated;
 * call reset() once the server has answered.
 */
export function useIntentKey() {
  const ref = useRef<{ fingerprint: string; key: string } | null>(null);
  return {
    get(fingerprint: string): string {
      if (!ref.current || ref.current.fingerprint !== fingerprint) ref.current = { fingerprint, key: newKey() };
      return ref.current.key;
    },
    reset() {
      ref.current = null;
    },
  };
}
