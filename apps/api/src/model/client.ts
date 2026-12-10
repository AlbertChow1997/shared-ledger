import { type Health, type InferenceInput, ModelError } from './types.js';

export interface CallOptions {
  signal?: AbortSignal;
  requestId?: string;
  timeoutMs?: number;
}

/**
 * HTTP/JSON client for the model service. Sends only the dedicated model
 * credential and forwards the request ID. Never logs payloads.
 */
export class ModelClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string | undefined,
    private readonly timeoutMs: number,
  ) {}

  async health(opts: CallOptions = {}): Promise<Health> {
    const raw = await this.call('GET', '/internal/v1/health', undefined, opts);
    const h = raw as Partial<Health> | null;
    const versionOk = h?.modelVersion === null || (typeof h?.modelVersion === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(h.modelVersion));
    if (!h || (h.status !== 'READY' && h.status !== 'UNAVAILABLE') || !versionOk) {
      throw new ModelError('INVALID_OUTPUT', 'Health response has an unexpected shape.');
    }
    return { status: h.status, modelVersion: h.modelVersion ?? null };
  }

  /** Returns the raw JSON; callers must validate it against the input. */
  infer(input: InferenceInput, opts: CallOptions = {}): Promise<unknown> {
    return this.call('POST', '/internal/v1/inferences', input, opts);
  }

  private async call(method: string, path: string, body: unknown, opts: CallOptions): Promise<unknown> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    const headers: Record<string, string> = {};
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (opts.requestId) headers['x-request-id'] = opts.requestId;
    if (body !== undefined) headers['content-type'] = 'application/json';

    let res: Response;
    let text: string;
    try {
      res = await fetch(new URL(path, this.baseUrl), {
        method,
        headers,
        signal,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      text = await res.text();
    } catch (err) {
      if (signal.aborted) throw new ModelError('TIMEOUT', 'The model did not answer in time.');
      throw new ModelError('UNREACHABLE', `The model service is unreachable: ${(err as Error).message}`);
    }
    if (res.status === 503) throw new ModelError('UNAVAILABLE', 'The model is not loaded.', 503);
    if (!res.ok) throw new ModelError('HTTP_ERROR', `The model answered HTTP ${res.status}.`, res.status);
    try {
      return JSON.parse(text);
    } catch {
      throw new ModelError('INVALID_OUTPUT', 'The model answered with invalid JSON.');
    }
  }
}
