import type { Balances, Expense, Group, Home, Insight, Invitation, LedgerPage, Me, NewExpense, Session, Settlement } from './types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

// The session token lives in memory only, as the API guide asks.
// Reloading the page means signing in again.
let token: string | null = null;
let onExpired: (() => void) | null = null;

export const auth = {
  set(t: string) {
    token = t;
  },
  clear() {
    token = null;
  },
  onExpired(cb: () => void) {
    onExpired = cb;
  },
};

async function request<T>(
  method: string,
  path: string,
  opts: { body?: unknown; idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check that the API is running.');
  }
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as { code?: string; message?: string; requestId?: string } | null;
  if (!res.ok) {
    if (res.status === 401 && token) onExpired?.();
    throw new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? res.statusText, data?.requestId);
  }
  return data as T;
}

const q = (params: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
};

export const api = {
  register: (body: { email: string; password: string; displayName: string }) => request<Me>('POST', '/auth/register', { body }),
  login: (body: { email: string; password: string }) => request<Session>('POST', '/auth/login', { body }),
  logout: () => request<void>('DELETE', '/auth/session'),
  me: () => request<Me>('GET', '/me'),
  setDefaultGroup: (groupId: string) => request<Me>('PUT', '/me/default-group', { body: { groupId } }),
  home: (groupId?: string, signal?: AbortSignal) => request<Home>('GET', `/home${q({ groupId })}`, signal ? { signal } : {}),
  createGroup: (name: string, idempotencyKey: string) => request<Group>('POST', '/groups', { body: { name }, idempotencyKey }),
  invite: (groupId: string) => request<Invitation>('POST', `/groups/${groupId}/invitations`),
  join: (inviteToken: string) => request<Group>('POST', '/memberships', { body: { inviteToken } }),
  entries: (groupId: string, cursor?: string, limit = 20) =>
    request<LedgerPage>('GET', `/groups/${groupId}/entries${q({ cursor, limit })}`),
  balances: (groupId: string) => request<Balances>('GET', `/groups/${groupId}/balances`),
  createExpense: (groupId: string, body: NewExpense, idempotencyKey: string) =>
    request<Expense>('POST', `/groups/${groupId}/expenses`, { body, idempotencyKey }),
  insights: (groupId: string, asOf?: string) => request<Insight>('GET', `/groups/${groupId}/insights${q({ asOf })}`),
  settle: (groupId: string, body: { toUserId: string; expectedVersion: number; expectedAmountMinor: number }, idempotencyKey: string) =>
    request<Settlement>('POST', `/groups/${groupId}/settlements`, { body, idempotencyKey }),
};

export const newKey = () => crypto.randomUUID();
