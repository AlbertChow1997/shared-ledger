import type { FastifyInstance } from 'fastify';
import { isCalendarDate, localDate } from '../clock.js';
import type { ExpenseDoc } from '../db.js';
import { unprocessable } from '../errors.js';
import { totalsNarrative } from '../insights/narrative.js';
import { buildSeries, computeTotals } from '../insights/totals.js';
import { type InferenceInput, ModelError, type ModelFailure, type Totals } from '../model/types.js';
import { validateOutput } from '../model/validate.js';
import { groupParams } from '../schemas.js';
import { entriesUpTo, requireMember } from '../views.js';

type FallbackReason = 'TIMEOUT' | 'UNAVAILABLE' | 'INVALID_OUTPUT' | 'PROBE_FAILED';

const reasonFor = (kind: ModelFailure): FallbackReason =>
  kind === 'TIMEOUT' ? 'TIMEOUT' : kind === 'INVALID_OUTPUT' ? 'INVALID_OUTPUT' : 'UNAVAILABLE';

/**
 * 30-day spending and calendar-month reminders. Totals always come from the
 * ledger; the model only adds a narrative and reminders. Any model problem
 * degrades to TOTALS_ONLY with a reason, never to an error, as long as the
 * ledger can be read. Reminders are for human review only.
 */
export async function insightRoutes(app: FastifyInstance) {
  const { cols, clock, config, model, monitoring } = app.ctx;

  app.get<{ Params: { groupId: string }; Querystring: { asOf?: string } }>(
    '/groups/:groupId/insights',
    {
      config: { operationId: 'getInsights' },
      schema: {
        params: groupParams,
        querystring: { type: 'object', additionalProperties: false, properties: { asOf: { type: 'string', maxLength: 10 } } },
      },
    },
    async (req) => {
      const userId = req.user!.userId;
      const today = localDate(clock.now(), config.timeZone);
      const asOf = req.query.asOf ?? today;
      if (!isCalendarDate(asOf)) throw unprocessable('INVALID_DATE', 'asOf must be a date (YYYY-MM-DD).');
      if (asOf > today) throw unprocessable('INVALID_DATE', 'The report cut-off cannot be in the future.');

      // Pin one ledger version; all ledger reads finish before the model is called.
      const group = await requireMember(cols, req.params.groupId, userId);
      const expenses = (await entriesUpTo(cols, group._id, group.version)).filter((e): e is ExpenseDoc => e.type === 'EXPENSE');
      const totals = computeTotals(expenses, asOf);
      const { series, keyById } = buildSeries(expenses, asOf);
      const base = { groupId: group._id, version: group.version, asOf, totals };

      const totalsOnly = (reason: FallbackReason) => ({
        ...base,
        mode: 'TOTALS_ONLY' as const,
        modelVersion: null,
        narrative: totalsNarrative(totals),
        reminders: [], // empty because no assessment was available, not because nothing is missing
        insufficientSeries: null,
        reason,
      });

      // Only dates, categories and aggregate amounts leave the app.
      const input: InferenceInput = { asOf, totals: totals satisfies Totals, series };
      let output;
      try {
        output = validateOutput(await model.infer(input, { requestId: req.id }), input);
      } catch (err) {
        if (!(err instanceof ModelError)) throw err;
        req.log.warn({ kind: err.kind, status: err.status }, 'model unavailable for insights; serving totals only');
        if (err.kind === 'INVALID_OUTPUT') monitoring.trigger('invalid live model output');
        return totalsOnly(reasonFor(err.kind));
      }

      monitoring.noteVersion(output.modelVersion);
      const gate = await monitoring.gate(output.modelVersion);
      if (gate.quarantined) return totalsOnly('PROBE_FAILED');

      const reminders = output.findings
        .map((f) => ({ recurringKey: keyById.get(f.seriesId)!, expectedOn: f.expectedOn, graceDays: f.graceDays, historyMonths: f.historyMonths }))
        .sort((a, b) => (a.recurringKey < b.recurringKey ? -1 : a.recurringKey > b.recurringKey ? 1 : 0));
      return {
        ...base,
        mode: 'MODEL' as const,
        modelVersion: output.modelVersion,
        narrative: output.narrative,
        reminders,
        insufficientSeries: output.insufficientSeries,
        reason: null,
      };
    },
  );
}
