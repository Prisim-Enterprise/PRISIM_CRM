import { fyLabel } from '../accounting/shared';

// Report periods. Pure, so the boundaries can be tested on their own.

export const PERIODS = ['month', 'quarter', 'three_months', 'year', 'financial_year'] as const;
export type Period = (typeof PERIODS)[number];

const key = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
export const monthName = (month: string) =>
  new Date(`${month}-15T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * The period of the given kind that contains `month` ("2026-11"). Quarters follow the financial year
 * (Q1 starts in its first month). "three_months" is the exception: the three months ending with `month`.
 */
export function reportPeriod(period: Period, month: string, fyStart: number) {
  const [y, m] = month.split('-').map(Number);
  const index = y * 12 + (m - 1);
  /** How many months into the financial year this month is. */
  const intoYear = (m - fyStart + 12) % 12;
  const [start, length] = {
    month: [index, 1], quarter: [index - (intoYear % 3), 3], three_months: [index - 2, 3],
    year: [index - (m - 1), 12], financial_year: [index - intoYear, 12],
  }[period];

  const months = Array.from({ length }, (_, i) => key(start + i));
  const first = months[0], last = months[length - 1];
  const next = `${key(start + length)}-01`;
  const to = new Date(new Date(`${next}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
  const span = `${first.slice(0, 4) === last.slice(0, 4) ? monthName(first).replace(/ \d{4}$/, '') : monthName(first)} – ${monthName(last)}`;
  const fy = fyLabel(`${first}-01`, fyStart);
  const label = {
    month: monthName(month), quarter: `Q${Math.floor(intoYear / 3) + 1} of FY ${fy} (${span})`, three_months: `3 months, ${span}`,
    year: `the year ${y}`, financial_year: `financial year ${fy} (${span})`,
  }[period];
  /** from and to are the first and last day; next is the day after. All are dates in the business timezone. */
  return { period, month, months, from: `${first}-01`, to, next, label };
}
