// Mirrors the schemas in openapi.yaml.

export type Category = 'RENT' | 'UTILITIES' | 'GROCERIES' | 'DINING' | 'TRANSPORT' | 'OTHER';
export const CATEGORIES: Category[] = ['GROCERIES', 'TRANSPORT', 'UTILITIES', 'RENT', 'DINING', 'OTHER'];

export interface Me {
  userId: string;
  displayName: string;
  defaultGroupId: string | null;
}

export interface Session {
  accessToken: string;
  tokenType: 'Bearer';
  expiresAt: string;
  user: Me;
}

export interface Member {
  userId: string;
  displayName: string;
}

export interface Group {
  groupId: string;
  name: string;
  currency: 'EUR';
  ownerId: string;
  version: number;
  members: Member[];
}

export interface Share {
  userId: string;
  amountMinor: number;
}

interface EntryBase {
  entryId: string;
  groupId: string;
  version: number;
  createdBy: string;
  createdAt: string;
  currency: 'EUR';
}

export interface Expense extends EntryBase {
  type: 'EXPENSE';
  title: string;
  category: Category;
  amountMinor: number;
  occurredOn: string;
  paidBy: string;
  shares: Share[];
  recurringKey?: string;
}

export interface Settlement extends EntryBase {
  type: 'SETTLEMENT';
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

export type Entry = Expense | Settlement;

export interface Debt {
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

export interface Balances {
  groupId: string;
  version: number;
  currency: 'EUR';
  debts: Debt[];
  myPayableMinor: number;
  myReceivableMinor: number;
}

export interface Home {
  groups: Group[];
  defaultGroupId: string | null;
  activeGroupId: string | null;
  balances: Balances | null;
  recent: Entry[];
}

export interface Invitation {
  inviteToken: string;
  expiresAt: string;
}

export interface LedgerPage {
  items: Entry[];
  nextCursor: string | null;
}

export interface NewExpense {
  title: string;
  category: Category;
  amountMinor: number;
  occurredOn: string;
  expectedVersion: number;
  participantIds?: string[];
  recurringKey?: string;
}

export interface Reminder {
  recurringKey: string;
  expectedOn: string;
  graceDays: number;
  historyMonths: number;
}

export interface Insight {
  groupId: string;
  version: number;
  asOf: string;
  totals: {
    fromDate: string;
    throughDate: string;
    currency: 'EUR';
    expenseCount: number;
    totalMinor: number;
    categories: { category: Category; totalMinor: number }[];
  };
  mode: 'MODEL' | 'TOTALS_ONLY';
  modelVersion: string | null;
  narrative: string;
  reminders: Reminder[];
  insufficientSeries: number | null;
  reason: 'TIMEOUT' | 'UNAVAILABLE' | 'INVALID_OUTPUT' | 'PROBE_FAILED' | null;
}
