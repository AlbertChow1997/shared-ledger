import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { addDays } from '../src/clock.js';
import { totalsNarrative } from '../src/insights/narrative.js';
import type { Finding, InferenceInput, ModelOutput } from '../src/model/types.js';

export const MODEL_TOKEN = 'test-model-token-0123456789';

/**
 * correct: independent TS reference of seasonal-median-v1.
 * ignore_current_month: healthy but wrong (same fault as the Python demo mode).
 * unavailable: health UNAVAILABLE, inference 503. slow: answers after 1 s.
 * garbage: well-formed JSON whose narrative contradicts the totals.
 */
export type FakeMode = 'correct' | 'ignore_current_month' | 'unavailable' | 'slow' | 'garbage';

/** Independent re-implementation of docs/MANOLO.md §1, used as a test double. */
export function referenceModel(input: InferenceInput, ignoreCurrentMonth = false): ModelOutput {
  const { asOf } = input;
  const [year, month] = asOf.split('-').map(Number) as [number, number];
  const currentKey = asOf.slice(0, 7);
  const findings: Finding[] = [];
  let insufficient = 0;
  for (const s of input.series) {
    const earliest = new Map<string, number>();
    for (const d of [...new Set(s.dates)].filter((d) => d <= asOf).sort()) {
      if (!earliest.has(d.slice(0, 7))) earliest.set(d.slice(0, 7), Number(d.slice(8)));
    }
    const days: number[] = [];
    let y = year;
    let m = month;
    for (;;) {
      m -= 1;
      if (m === 0) [y, m] = [y - 1, 12];
      const key = `${y}-${String(m).padStart(2, '0')}`;
      if (days.length >= 6 || !earliest.has(key)) break;
      days.push(earliest.get(key)!);
    }
    if (days.length < 3 || Math.max(...days) - Math.min(...days) > 6) {
      insufficient += 1;
      continue;
    }
    const sorted = [...days].sort((a, b) => a - b);
    const n = sorted.length;
    const median = n % 2 ? sorted[(n - 1) / 2]! : Math.floor((sorted[n / 2 - 1]! + sorted[n / 2]! + 1) / 2);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const expectedOn = `${currentKey}-${String(Math.min(median, lastDay)).padStart(2, '0')}`;
    if (earliest.has(currentKey) && !ignoreCurrentMonth) continue;
    if (asOf > addDays(expectedOn, 3)) findings.push({ seriesId: s.seriesId, expectedOn, graceDays: 3, historyMonths: days.length });
  }
  findings.sort((a, b) => (a.seriesId < b.seriesId ? -1 : 1));
  return { modelVersion: 'seasonal-median-v1', narrative: totalsNarrative(input.totals), findings, insufficientSeries: insufficient };
}

export async function startFakeModel() {
  const state = { mode: 'correct' as FakeMode, inferences: [] as Array<{ headers: IncomingHttpHeaders; body: InferenceInput }> };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== `Bearer ${MODEL_TOKEN}`) return send(401, { code: 'INVALID_CREDENTIALS' });
      if (req.url === '/internal/v1/health') {
        return send(200, state.mode === 'unavailable' ? { status: 'UNAVAILABLE', modelVersion: null } : { status: 'READY', modelVersion: 'seasonal-median-v1' });
      }
      if (req.url === '/internal/v1/inferences' && req.method === 'POST') {
        const body = JSON.parse(raw) as InferenceInput;
        state.inferences.push({ headers: req.headers, body });
        if (state.mode === 'unavailable') return send(503, { code: 'MODEL_UNAVAILABLE' });
        if (state.mode === 'slow') await new Promise((r) => setTimeout(r, 1000));
        if (state.mode === 'garbage') return send(200, { modelVersion: 'seasonal-median-v1', narrative: 'All good!', findings: [], insufficientSeries: 0 });
        return send(200, referenceModel(body, state.mode === 'ignore_current_month'));
      }
      send(404, { code: 'NOT_FOUND' });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
