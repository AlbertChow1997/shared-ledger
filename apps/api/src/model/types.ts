// Wire types for the model service (openapi.yaml: InferenceInput, ModelOutput, Health).
import type { Category } from '../db.js';

export interface CategoryTotal {
  category: Category;
  totalMinor: number;
}

export interface Totals {
  fromDate: string;
  throughDate: string;
  currency: 'EUR';
  expenseCount: number;
  totalMinor: number;
  categories: CategoryTotal[];
}

export interface Series {
  seriesId: string;
  dates: string[];
}

export interface InferenceInput {
  asOf: string;
  totals: Totals;
  series: Series[];
}

export interface Finding {
  seriesId: string;
  expectedOn: string;
  graceDays: number;
  historyMonths: number;
}

export interface ModelOutput {
  modelVersion: string;
  narrative: string;
  findings: Finding[];
  insufficientSeries: number;
}

export interface Health {
  status: 'READY' | 'UNAVAILABLE';
  modelVersion: string | null;
}

export type ModelFailure = 'TIMEOUT' | 'UNAVAILABLE' | 'UNREACHABLE' | 'HTTP_ERROR' | 'INVALID_OUTPUT';

export class ModelError extends Error {
  constructor(
    readonly kind: ModelFailure,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}
