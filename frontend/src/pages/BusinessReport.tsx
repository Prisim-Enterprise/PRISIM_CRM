import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { format } from 'date-fns';
import { ChevronLeft, ChevronRight, Download, Printer } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, Card, ErrorBox, Input, PageHeader, Select, Spinner, StatCard, Table, Td, Th } from '../components/ui';
import { dayLabel, downloadCsv, rupees } from './accounting/shared';

type Period = 'month' | 'quarter' | 'three_months' | 'year' | 'financial_year';
type Kind = 'text' | 'number' | 'money' | 'percent' | 'date';
type Cell = string | number | null;
interface ReportTable { title: string; columns: { label: string; kind: Kind }[]; rows: Cell[][]; total?: Cell[] }
interface Section { title: string; stats: { label: string; value: number | null; kind: Kind; note?: string }[]; tables: ReportTable[]; notes?: string[] }
interface Report {
  period: Period; month: string; label: string; from: string; to: string; asOf: string; final: boolean; generatedAt: string;
  sections: Section[]; hidden: string[];
}

/** Each kind of report, how far the arrows move, and what the chosen month means for it. */
const PERIODS: Record<Period, { label: string; step: number; hint: string }> = {
  month: { label: 'Monthly', step: 1, hint: 'The chosen month' },
  quarter: { label: 'Quarterly', step: 3, hint: 'The financial-year quarter containing this month' },
  three_months: { label: '3 months', step: 3, hint: 'The three months ending with this month' },
  year: { label: 'Annual (January – December)', step: 12, hint: 'The calendar year containing this month' },
  financial_year: { label: 'Financial year', step: 12, hint: 'The financial year containing this month' },
};
const thisMonth = () => format(new Date(), 'yyyy-MM');
const shift = (month: string, n: number) => { const [y, m] = month.split('-').map(Number); return format(new Date(y, m - 1 + n, 1), 'yyyy-MM'); };

const show = (v: Cell, kind: Kind) => {
  if (v === null) return kind === 'percent' ? '—' : '';
  if (kind === 'money') return rupees(Number(v));
  if (kind === 'percent') return `${Math.round(Number(v) * 100)}%`;
  if (kind === 'number') return Number(v).toLocaleString('en-IN');
  return kind === 'date' ? dayLabel(String(v)) : String(v);
};
const raw = (v: Cell, kind: Kind): string | number => (v === null ? '' : kind === 'percent' ? show(v, kind) : v);
const isText = (k: Kind) => k === 'text' || k === 'date';

/** The whole business for a month, quarter, three months, calendar year or financial year. */
export function BusinessReport() {
  const [period, setPeriod] = useState<Period>('month');
  const [month, setMonth] = useState(thisMonth());
  const q = useQuery({
    queryKey: ['business-report', period, month], queryFn: () => api.get<Report>('/reports/business', { period, month }),
    placeholderData: keepPreviousData, staleTime: 0,
  });
  const r = q.data;
  // While another period loads, the old one stays on screen but can't be printed or saved by mistake.
  const ready = !!r && !q.isPlaceholderData && !q.error;
  const status = r && (r.final ? `${dayLabel(r.from)} to ${dayLabel(r.to)}` : `${dayLabel(r.from)} to ${dayLabel(r.to)}, so far (as of ${dayLabel(r.asOf)})`);
  const missing = r?.hidden.length ? `Not included, because your access doesn't cover it: ${r.hidden.join(', ')}.` : '';

  const move = (dir: 1 | -1) => { const m = shift(month, dir * PERIODS[period].step); setMonth(m > thisMonth() ? thisMonth() : m); };
  const fileName = () => `prisim-business-report-${r!.period.replace('_', '-')}-${r!.from}-to-${r!.to}`;
  const print = () => {
    const title = document.title;
    document.title = fileName();
    window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
    window.print();
  };
  const download = () => downloadCsv(`${fileName()}.csv`, [
    [`Report of ${r!.label}`], [status!], [`Generated ${format(new Date(r!.generatedAt), 'd MMM yyyy, h:mm a')}`], ...(missing ? [[missing]] : []),
    ...r!.sections.flatMap((s) => [
      [], [s.title.toUpperCase()], ['Figure', 'Value', 'Note'],
      ...s.stats.map((x) => [x.label, raw(x.value, x.kind), x.note ?? '']),
      ...s.tables.filter((t) => t.rows.length).flatMap((t) => [
        [], [t.title], t.columns.map((c) => (c.kind === 'money' ? `${c.label} (INR)` : c.label)),
        ...[...t.rows, ...(t.total ? [t.total] : [])].map((row) => row.map((v, i) => raw(v, t.columns[i].kind))),
      ]),
      ...(s.notes ?? []).map((n) => [n]),
    ]),
  ]);

  return (
    <div className="space-y-5">
      <div className="print:hidden">
        <PageHeader title="Business report" subtitle="Everything recorded in the CRM for the period you choose."
          actions={<>
            <Button variant="secondary" onClick={print} disabled={!ready}><Printer className="h-4 w-4" />Print / PDF</Button>
            <Button onClick={download} disabled={!ready}><Download className="h-4 w-4" />Download (Excel / CSV)</Button>
          </>} />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="w-64" aria-label="Report type">
            {(Object.keys(PERIODS) as Period[]).map((p) => <option key={p} value={p}>{PERIODS[p].label}</option>)}
          </Select>
          <Button variant="secondary" onClick={() => move(-1)} aria-label="Earlier" title="Earlier"><ChevronLeft className="h-4 w-4" /></Button>
          <Input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} className="w-44" aria-label="Report month" />
          <Button variant="secondary" onClick={() => move(1)} disabled={!ready || !r.final} aria-label="Later" title="Later"><ChevronRight className="h-4 w-4" /></Button>
          <span className="text-xs text-slate-500">{PERIODS[period].hint}</span>
        </div>
      </div>

      {q.error ? <ErrorBox error={q.error} /> : !r ? <Spinner /> : (
        <div id="business-report" className={clsx('space-y-6', !ready && 'opacity-50')} aria-busy={!ready}>
          <div>
            <h2 className="text-xl font-semibold text-slate-900">Report of {r.label}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-600">
              {status}
              {r.final ? <Badge className="bg-green-100 text-green-800">Period ended</Badge> : <Badge className="bg-amber-100 text-amber-800">In progress</Badge>}
              <span className="text-xs text-slate-500">Generated {format(new Date(r.generatedAt), 'd MMM yyyy, h:mm a')}</span>
            </p>
            {missing && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{missing}</p>}
          </div>
          {r.sections.map((s) => (
            <section key={s.title} className="space-y-3">
              <h3 className="border-b border-slate-200 pb-1 text-lg font-semibold text-slate-900 print:break-after-avoid">{s.title}</h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 print:grid-cols-4">
                {s.stats.map((x) => (
                  <div key={x.label} className="print:break-inside-avoid">
                    <StatCard label={x.label} value={show(x.value, x.kind)} sub={x.note} tone={x.kind === 'money' && (x.value ?? 0) < 0 ? 'bad' : 'default'} />
                  </div>
                ))}
              </div>
              {s.tables.filter((t) => t.rows.length).map((t) => <TableCard key={t.title} t={t} />)}
              {s.notes?.map((n) => <p key={n} className="text-xs text-slate-500">{n}</p>)}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function TableCard({ t }: { t: ReportTable }) {
  const cells = (row: Cell[]) => row.map((v, i) => {
    const { kind } = t.columns[i];
    return <Td key={i} className={clsx(!isText(kind) && 'text-right tabular-nums', kind === 'text' && '[overflow-wrap:anywhere]')}>{show(v, kind)}</Td>;
  });
  return (
    // Short tables stay whole on paper; long ones run on to the next page under a repeated heading.
    <Card title={t.title} className={clsx('report-table', t.rows.length <= 12 && 'print:break-inside-avoid')}>
      <Table>
        <thead><tr>{t.columns.map((c) => <Th key={c.label} className={isText(c.kind) ? undefined : 'text-right'}>{c.label}</Th>)}</tr></thead>
        <tbody>
          {t.rows.map((row, i) => <tr key={i} className="print:break-inside-avoid">{cells(row)}</tr>)}
          {t.total && <tr className="bg-slate-50 font-semibold print:break-inside-avoid">{cells(t.total)}</tr>}
        </tbody>
      </Table>
    </Card>
  );
}
