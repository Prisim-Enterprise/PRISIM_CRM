import { BadRequestException, Controller, Get, Injectable, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { UNLINKED } from '../accounting/analysis';
import { AnalysisService } from '../accounting/analysis.service';
import { LedgerService } from '../accounting/ledger.service';
import { AccountingSettingsService } from '../accounting/settings.service';
import { day, invoiceInclude, iso, num, r2, shapeInvoice, shapeReceipt, receiptInclude } from '../accounting/shared';
import { AuthUser, CurrentUser, RequireAny } from '../common/current-user';
import { localDateKey, parseLocalDate } from '../common/time';
import { PrismaService } from '../prisma/prisma.service';
import { totals as quotationTotals } from '../quotations/quotations';
import { MonthlyReportService } from './monthly';
import { monthName, Period, PERIODS, reportPeriod } from './period';

class BusinessQuery {
  @IsOptional() @IsIn(PERIODS) period?: Period;
  @IsOptional() @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/, { message: 'month must look like 2026-11' }) month?: string;
}

// The report is a list of sections made of figures and tables. The screen, the printout and the
// download all show this same list, so they can't disagree.
export type Kind = 'text' | 'number' | 'money' | 'percent' | 'date';
type Cell = string | number | null;
export interface Stat { label: string; value: number | null; kind: Exclude<Kind, 'text' | 'date'>; note?: string }
export interface ReportTable { title: string; columns: { label: string; kind: Kind }[]; rows: Cell[][]; total?: Cell[] }
export interface Section { title: string; stats: Stat[]; tables: ReportTable[]; notes?: string[] }

type Range = ReturnType<typeof reportPeriod> & { start: Date; end: Date; asOf: string };

const stat = (label: string, value: number | null, kind: Stat['kind'] = 'number', note?: string): Stat => ({ label, value, kind, ...(note ? { note } : {}) });
const table = (title: string, columns: [string, Kind][], rows: Cell[][], total?: Cell[]): ReportTable =>
  ({ title, columns: columns.map(([label, kind]) => ({ label, kind })), rows, ...(total && rows.length ? { total } : {}) });
const words = (v: string) => { const s = v.toLowerCase().replace(/_/g, ' '); return s[0].toUpperCase() + s.slice(1); };
const sum = (list: number[]) => r2(list.reduce((a, n) => a + n, 0));

export interface InvoiceDoc {
  number: string; clientId: string | null; clientName: string; date: string; dueDate: string | null; total: number;
  /** Uploaded invoices have an amount received but no payment dates, so it counts whatever the period. */
  payments: { amount: number; date: string | null }[];
}

/**
 * Invoice figures for a period. Invoiced is what was dated in it. Outstanding and overdue are how things
 * stood at the end of it (or stand on `asOf`, when it isn't over): later invoices and payments are left out.
 */
export function invoiceFigures(docs: InvoiceDoc[], from: string, to: string, asOf: string) {
  const issued = docs.filter((d) => d.date >= from && d.date <= to);
  const balance = (d: InvoiceDoc) => r2(Math.max(0, d.total - sum(d.payments.filter((p) => !p.date || p.date <= to).map((p) => p.amount))));
  const open = docs.filter((d) => d.date <= to && balance(d) > 0);
  const late = open.filter((d) => d.dueDate && d.dueDate < asOf);
  return {
    issued: issued.map((d) => ({ ...d, balance: balance(d) })), invoiced: sum(issued.map((d) => d.total)),
    outstanding: sum(open.map(balance)), overdue: sum(late.map(balance)), overdueCount: late.length,
  };
}

@Injectable()
export class BusinessReportService {
  constructor(
    private prisma: PrismaService, private team: MonthlyReportService, private cfg: AccountingSettingsService,
    private ledger: LedgerService, private analysis: AnalysisService,
  ) {}

  async build(u: AuthUser, period: Period = 'month', month = localDateKey(new Date()).slice(0, 7)) {
    const { fyStartMonth } = await this.cfg.settings();
    const p = reportPeriod(period, month, fyStartMonth);
    const today = localDateKey(new Date());
    if (p.from > today) throw new BadRequestException('That period has not started yet');
    const final = p.to < today;
    const r: Range = { ...p, start: parseLocalDate(p.from), end: parseLocalDate(p.next), asOf: final ? p.to : today };
    const can = (...keys: string[]) => keys.some((k) => u.permissions.has(k));

    // Opening the report doesn't open anything else: each section needs the access its own page needs.
    const parts: [string, boolean, () => Promise<Section>][] = [
      ['Money', can('accounting.manage'), () => this.money(r)],
      ['Payroll', can('accounting.payroll.manage'), () => this.payroll(r)],
      ['Leads and sales', true, () => this.leads(r)],
      ['Quotations', can('quotations.manage'), () => this.quotations(r)],
      ['Clients', can('clients.view.all', 'clients.manage'), () => this.clients(r)],
      ['Media', can('media.view.all', 'media.manage'), () => this.media(r, u.roleKeys.includes('super_admin'))],
      ['SEO', can('seo.view.all', 'seo.manage'), () => this.seo(r)],
      ['Feedback and queries', can('feedback.view.all'), () => this.feedback(r)],
      ['Team and tasks', true, () => this.people(u, r)],
    ];
    const sections: Section[] = [];
    // One at a time: the hosted database allows only a few connections per request.
    for (const [, allowed, load] of parts) if (allowed) sections.push(await load());
    return {
      period, month, label: p.label, from: p.from, to: p.to, asOf: r.asOf, final, generatedAt: new Date(), fyStartMonth,
      sections, hidden: parts.filter(([, allowed]) => !allowed).map(([title]) => title),
    };
  }

  private async money(r: Range): Promise<Section> {
    const range = { from: r.from, to: r.to };
    const dates = { gte: day(r.from), lte: day(r.to) };
    const s = await this.cfg.settings();
    const ledger = await this.ledger.ledger(range);
    const byClient = await this.analysis.clients(range);
    // Cancelled invoices are never part of any amount; they are only listed, with the reason.
    const invoices = (await this.prisma.acctInvoice.findMany({ where: { cancelled: false, date: { lte: day(r.to) } }, include: invoiceInclude, orderBy: { date: 'asc' } })).map((i) => shapeInvoice(i, s));
    const files = await this.prisma.acctInvoiceFile.findMany({
      where: { amount: { not: null }, invoiceDate: { not: null, lte: day(r.to) } },
      select: { invoiceNumber: true, clientId: true, client: { select: { name: true } }, invoiceDate: true, dueDate: true, amount: true, amountReceived: true },
    });
    const cancelled = await this.prisma.acctInvoice.findMany({ where: { cancelled: true, date: dates }, select: { number: true, clientName: true, date: true, cancelReason: true }, orderBy: { date: 'asc' } });
    const receipts = (await this.prisma.acctPurchaseReceipt.findMany({ where: { cancelled: false, date: dates }, include: receiptInclude })).map(shapeReceipt);
    const newProjects = await this.prisma.acctProject.count({ where: { createdAt: { gte: r.start, lt: r.end } } });

    const docs: InvoiceDoc[] = [
      ...invoices.map((i) => ({ number: i.number, clientId: i.clientId, clientName: i.clientName, date: i.date, dueDate: i.dueDate, total: i.total, payments: i.payments.map((x) => ({ amount: x.amount, date: x.paidOn })) })),
      ...files.map((f) => ({ number: f.invoiceNumber ?? 'Uploaded', clientId: f.clientId, clientName: f.client.name, date: iso(f.invoiceDate)!, dueDate: iso(f.dueDate), total: num(f.amount), payments: [{ amount: num(f.amountReceived), date: null }] })),
    ];
    const inv = invoiceFigures(docs, r.from, r.to, r.asOf);
    const gst = sum(invoices.filter((i) => i.date >= r.from).map((i) => i.gst));
    const approved = ledger.expenses.filter((e) => e.status === 'APPROVED' || e.status === 'PAID');
    const pending = ledger.expenses.filter((e) => e.status === 'PENDING');
    const received = sum(ledger.income.map((i) => i.amount)), spent = sum(approved.map((e) => e.amount));

    // Per client. Costs that aren't for a client get their own line, so the columns add up to the totals above.
    const rows = new Map<string, { name: string; invoiced: number; received: number; spent: number }>();
    for (const c of byClient.clients) rows.set(c.clientId ?? UNLINKED, { name: c.name, invoiced: 0, received: c.received, spent: c.spent });
    for (const d of inv.issued) {
      const k = d.clientId ?? UNLINKED;
      const row = rows.get(k) ?? { name: d.clientId ? d.clientName : 'Not linked to a client', invoiced: 0, received: 0, spent: 0 };
      row.invoiced = r2(row.invoiced + d.total);
      rows.set(k, row);
    }
    if (byClient.totals.overhead) rows.set('overhead', { name: 'Business costs (not for a client)', invoiced: 0, received: 0, spent: byClient.totals.overhead });
    const clientRows = [...rows.values()].filter((c) => c.invoiced || c.received || c.spent).sort((a, b) => b.received - a.received || b.invoiced - a.invoiced || a.name.localeCompare(b.name));

    const names = new Map(ledger.categories.map((c) => [c.id, c.name]));
    const categories = new Map<string, number>();
    for (const e of approved) { const n = (e.topCategoryId && names.get(e.topCategoryId)) || 'Uncategorized'; categories.set(n, r2((categories.get(n) ?? 0) + e.amount)); }
    const methods = new Map<string, number>();
    for (const i of ledger.income) methods.set(i.method, r2((methods.get(i.method) ?? 0) + i.amount));
    const desc = (m: Map<string, number>, name = (k: string) => k) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [name(k), v]);
    const inMonth = (d: string, m: string) => d.slice(0, 7) === m;

    return {
      title: 'Money',
      stats: [
        stat('Invoiced', inv.invoiced, 'money', `${inv.issued.length} invoice${inv.issued.length === 1 ? '' : 's'}, including GST`),
        stat('Received', received, 'money', 'Payments dated in this period'),
        stat('Spent', spent, 'money', 'Approved and paid expenses'),
        stat('Net (received − spent)', r2(received - spent), 'money'),
        stat('Outstanding', inv.outstanding, 'money', 'Unpaid at the end of the report'),
        stat('Overdue', inv.overdue, 'money', `${inv.overdueCount} past the due date`),
        stat('GST on invoices', gst, 'money', 'Uploaded invoices not included'),
        stat('Expenses waiting for approval', sum(pending.map((e) => e.amount)), 'money', `${pending.length} not counted as spent`),
        stat('New projects', newProjects),
        stat('Purchase receipts', sum(receipts.map((x) => x.total)), 'money', `${receipts.length} issued, not counted in the totals`),
      ],
      tables: [
        ...(r.months.length > 1 ? [table('Month by month', [['Month', 'text'], ['Invoiced', 'money'], ['Received', 'money'], ['Spent', 'money'], ['Net', 'money']],
          r.months.map((m) => {
            const got = sum(ledger.income.filter((i) => inMonth(i.date, m)).map((i) => i.amount)), out = sum(approved.filter((e) => inMonth(e.date, m)).map((e) => e.amount));
            return [monthName(m), sum(inv.issued.filter((d) => inMonth(d.date, m)).map((d) => d.total)), got, out, r2(got - out)];
          }), ['Total', inv.invoiced, received, spent, r2(received - spent)])] : []),
        table('By client', [['Client', 'text'], ['Invoiced', 'money'], ['Received', 'money'], ['Spent', 'money'], ['Net', 'money']],
          clientRows.map((c) => [c.name, c.invoiced, c.received, c.spent, r2(c.received - c.spent)]),
          ['Total', sum(clientRows.map((c) => c.invoiced)), sum(clientRows.map((c) => c.received)), sum(clientRows.map((c) => c.spent)), sum(clientRows.map((c) => c.received - c.spent))]),
        table('Spent by category', [['Category', 'text'], ['Amount', 'money']], desc(categories), ['Total', spent]),
        table('Received by payment method', [['Method', 'text'], ['Amount', 'money']], desc(methods, (m) => (m === 'UPI' ? m : words(m))), ['Total', received]),
        table('Invoices', [['Number', 'text'], ['Client', 'text'], ['Date', 'date'], ['Total', 'money'], ['Unpaid', 'money']],
          [...inv.issued].sort((a, b) => a.date.localeCompare(b.date)).map((d) => [d.number, d.clientName, d.date, d.total, d.balance]), ['Total', null, null, inv.invoiced, sum(inv.issued.map((d) => d.balance))]),
        table('Cancelled invoices (not counted)', [['Number', 'text'], ['Client', 'text'], ['Date', 'date'], ['Reason', 'text']],
          cancelled.map((c) => [c.number, c.clientName, iso(c.date), c.cancelReason ?? 'No reason recorded'])),
      ],
      notes: [
        'Uploaded invoices count as invoiced, and what was received on them reduces Outstanding. They have no payment dates, so that money is not in Received.',
      ],
    };
  }

  private async payroll(r: Range): Promise<Section> {
    const runs = await this.prisma.payrollRun.findMany({
      where: { month: { in: r.months }, status: { not: 'DRAFT' } }, orderBy: { month: 'asc' },
      select: { month: true, status: true, payslips: { select: { gross: true, totalDeductions: true, netPay: true, employerCost: true } } },
    });
    const rows = runs.map((x) => {
      const add = (k: 'gross' | 'totalDeductions' | 'netPay' | 'employerCost') => sum(x.payslips.map((s) => num(s[k])));
      return { month: x.month, status: words(x.status), people: x.payslips.length, gross: add('gross'), deductions: add('totalDeductions'), net: add('netPay'), cost: add('employerCost') };
    });
    const t = { gross: sum(rows.map((x) => x.gross)), deductions: sum(rows.map((x) => x.deductions)), net: sum(rows.map((x) => x.net)), cost: sum(rows.map((x) => x.cost)) };
    return {
      title: 'Payroll',
      stats: [stat('Gross pay', t.gross, 'money'), stat('Deductions', t.deductions, 'money'), stat('Net pay', t.net, 'money'), stat('Total cost', t.cost, 'money', 'Including employer contributions')],
      tables: [table('Payroll by month', [['Month', 'text'], ['Status', 'text'], ['Employees', 'number'], ['Gross', 'money'], ['Deductions', 'money'], ['Net pay', 'money'], ['Total cost', 'money']],
        rows.map((x) => [monthName(x.month), x.status, x.people, x.gross, x.deductions, x.net, x.cost]), ['Total', null, null, t.gross, t.deductions, t.net, t.cost])],
      notes: ['By salary month; drafts are left out. Do not add this to Spent: a payroll recorded as an expense when it was paid is already there.'],
    };
  }

  private async leads(r: Range): Promise<Section> {
    const inRange = { gte: r.start, lt: r.end };
    // Same definitions as the dashboard: converted and lost are status changes made in the period.
    const created = await this.prisma.lead.findMany({ where: { createdAt: inRange }, select: { createdAt: true, status: true, campaignName: true, source: { select: { name: true } } } });
    const changes = await this.prisma.leadStatusHistory.findMany({ where: { toStatus: { in: ['CONVERTED', 'LOST'] }, createdAt: inRange }, select: { createdAt: true, toStatus: true } });
    const followUpsAdded = await this.prisma.followUp.count({ where: { createdAt: inRange } });
    const followUpsDone = await this.prisma.followUp.count({ where: { status: 'COMPLETED', completedAt: inRange } });

    const group = (name: (l: (typeof created)[number]) => string) => {
      const m = new Map<string, { n: number; won: number }>();
      for (const l of created) { const k = name(l); const g = m.get(k) ?? { n: 0, won: 0 }; g.n += 1; if (l.status === 'CONVERTED') g.won += 1; m.set(k, g); }
      return [...m.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).map(([k, g]): Cell[] => [k, g.n, g.won, g.won / g.n]);
    };
    const won = created.filter((l) => l.status === 'CONVERTED').length;
    const converted = changes.filter((c) => c.toStatus === 'CONVERTED').length, lost = changes.length - converted;
    const share = created.length ? won / created.length : null;
    const cols: [string, Kind][] = [['New leads', 'number'], ['Of those, converted', 'number'], ['Rate', 'percent']];
    const total: Cell[] = ['Total', created.length, won, share];
    const byStatus = new Map<string, number>();
    for (const l of created) byStatus.set(l.status, (byStatus.get(l.status) ?? 0) + 1);
    return {
      title: 'Leads and sales',
      stats: [
        stat('New leads', created.length), stat('Converted', converted, 'number', 'In this period, including older leads'), stat('Lost', lost),
        stat('Conversion rate', share, 'percent', 'Of the new leads, converted so far'),
        stat('Follow-ups added', followUpsAdded), stat('Follow-ups completed', followUpsDone),
      ],
      tables: [
        ...(r.months.length > 1 ? [table('Month by month', [['Month', 'text'], ['New leads', 'number'], ['Converted', 'number'], ['Lost', 'number']],
          r.months.map((m, i) => {
            const a = parseLocalDate(`${m}-01`), b = i + 1 < r.months.length ? parseLocalDate(`${r.months[i + 1]}-01`) : r.end;
            const inside = (d: Date) => d >= a && d < b;
            return [monthName(m), created.filter((l) => inside(l.createdAt)).length,
              changes.filter((c) => c.toStatus === 'CONVERTED' && inside(c.createdAt)).length, changes.filter((c) => c.toStatus === 'LOST' && inside(c.createdAt)).length];
          }), ['Total', created.length, converted, lost])] : []),
        table('By source', [['Source', 'text'], ...cols], group((l) => l.source.name), total),
        table('By campaign', [['Campaign', 'text'], ...cols], group((l) => l.campaignName || 'No campaign'), total),
        table('Where the new leads stand today', [['Status', 'text'], ['Leads', 'number']], [...byStatus.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => [words(k), n]), ['Total', created.length]),
      ],
    };
  }

  private async quotations(r: Range): Promise<Section> {
    const rows = (await this.prisma.quotation.findMany({ where: { date: { gte: day(r.from), lte: day(r.to) } }, select: { status: true, items: true, gstRate: true } }))
      .map((q) => ({ status: q.status, total: quotationTotals(q.items as unknown as Parameters<typeof quotationTotals>[0], num(q.gstRate)).total }));
    const accepted = rows.filter((q) => q.status === 'ACCEPTED');
    const statuses = [...new Set(rows.map((q) => q.status))];
    const value = sum(rows.map((q) => q.total));
    return {
      title: 'Quotations',
      stats: [stat('Quotations', rows.length), stat('Value', value, 'money', 'Including GST'), stat('Accepted', accepted.length, 'number', 'As they stand today'), stat('Accepted value', sum(accepted.map((q) => q.total)), 'money')],
      tables: [table('By status today', [['Status', 'text'], ['Quotations', 'number'], ['Value', 'money']],
        statuses.map((s) => { const l = rows.filter((q) => q.status === s); return [words(s), l.length, sum(l.map((q) => q.total))]; }), ['Total', rows.length, value])],
    };
  }

  private async clients(r: Range): Promise<Section> {
    const inRange = { gte: r.start, lt: r.end };
    const added = await this.prisma.client.findMany({ where: { createdAt: inRange }, select: { name: true, status: true, createdAt: true }, orderBy: { createdAt: 'asc' } });
    const active = await this.prisma.client.count({ where: { status: 'ACTIVE' } });
    const workAdded = await this.prisma.clientWork.count({ where: { createdAt: inRange } });
    const done = await this.prisma.clientWork.findMany({ where: { status: 'DONE', completedAt: inRange }, select: { client: { select: { name: true } } } });
    const per = new Map<string, number>();
    for (const w of done) per.set(w.client.name, (per.get(w.client.name) ?? 0) + 1);
    return {
      title: 'Clients',
      stats: [stat('New clients', added.length), stat('Active clients', active, 'number', 'Today'), stat('Work added', workAdded), stat('Work completed', done.length)],
      tables: [
        table('New clients', [['Client', 'text'], ['Added', 'date'], ['Status today', 'text']], added.map((c) => [c.name, localDateKey(c.createdAt), words(c.status)])),
        table('Work completed by client', [['Client', 'text'], ['Completed', 'number']], [...per.entries()].sort((a, b) => b[1] - a[1]), ['Total', done.length]),
      ],
    };
  }

  private async media(r: Range, withExpenses: boolean): Promise<Section> {
    const inRange = { gte: r.start, lt: r.end };
    const items = await this.prisma.mediaItem.findMany({ where: { scheduledAt: inRange }, select: { kind: true, status: true } });
    const scripts = await this.prisma.mediaScript.count({ where: { createdAt: inRange } });
    const approved = await this.prisma.mediaScript.count({ where: { status: 'APPROVED', approvedAt: inRange } });
    const count = (kind: string | null, status?: string) => items.filter((i) => (!kind || i.kind === kind) && (!status || i.status === status)).length;
    const line = (kind: string | null): number[] => [count(kind), count(kind, 'DONE'), count(kind, 'CANCELLED')];
    const spend = withExpenses ? await this.prisma.mediaExpense.groupBy({ by: ['category'], where: { spentOn: { gte: day(r.from), lte: day(r.to) } }, _sum: { amount: true } }) : [];
    const spent = sum(spend.map((e) => num(e._sum.amount)));
    return {
      title: 'Media',
      stats: [
        stat('Scheduled', items.length), stat('Done', count(null, 'DONE')), stat('Cancelled', count(null, 'CANCELLED')),
        stat('Scripts written', scripts), stat('Scripts approved', approved),
        ...(withExpenses ? [stat('Shoot expenses', spent, 'money', 'Media page only, not part of Spent')] : []),
      ],
      tables: [
        table('By type', [['Type', 'text'], ['Scheduled', 'number'], ['Done', 'number'], ['Cancelled', 'number']], ['SHOOT', 'REEL', 'CONTENT', 'IMAGE'].filter((k) => count(k)).map((k) => [words(k), ...line(k)]), ['Total', ...line(null)]),
        ...(withExpenses ? [table('Shoot expenses', [['Category', 'text'], ['Amount', 'money']], spend.map((e) => [words(e.category), num(e._sum.amount)]), ['Total', spent])] : []),
      ],
      notes: ['Posting schedules are read live from Google Sheets and not kept in the CRM, so they are not in this report.'],
    };
  }

  private async seo(r: Range): Promise<Section> {
    const updates = await this.prisma.seoUpdate.findMany({ where: { workDate: { gte: day(r.from), lte: day(r.to) } }, select: { account: { select: { client: { select: { name: true } } } } } });
    const active = await this.prisma.seoAccount.count({ where: { status: 'ACTIVE' } });
    const per = new Map<string, number>();
    for (const x of updates) per.set(x.account.client.name, (per.get(x.account.client.name) ?? 0) + 1);
    return {
      title: 'SEO',
      stats: [stat('Updates', updates.length), stat('Clients worked on', per.size), stat('Active SEO accounts', active, 'number', 'Today')],
      tables: [table('Updates by client', [['Client', 'text'], ['Updates', 'number']], [...per.entries()].sort((a, b) => b[1] - a[1]), ['Total', updates.length])],
    };
  }

  /** Counts only: never who sent it, so anonymous feedback stays anonymous. */
  private async feedback(r: Range): Promise<Section> {
    const inRange = { gte: r.start, lt: r.end };
    const kinds = await this.prisma.feedback.groupBy({ by: ['kind'], where: { createdAt: inRange }, _count: true });
    const resolved = await this.prisma.feedback.count({ where: { resolvedAt: inRange } });
    const of = (k: string) => kinds.find((x) => x.kind === k)?._count ?? 0;
    return { title: 'Feedback and queries', stats: [stat('Feedback received', of('FEEDBACK')), stat('Queries received', of('QUERY')), stat('Resolved', resolved)], tables: [] };
  }

  private async people(u: AuthUser, r: Range): Promise<Section> {
    const t = await this.team.forRange(u, r.from, r.next);
    const joined = await this.prisma.user.count({ where: { deletedAt: null, email: { not: 'system@prisim.internal' }, createdAt: { gte: r.start, lt: r.end } } });
    const keys = ['tasksAssigned', 'tasksCompleted', 'late', 'overdueOpen', 'followUpsCompleted', 'leadsConverted', 'clientWorkDone', 'seoUpdates', 'mediaDone'] as const;
    const cols = ['Assigned', 'Completed', 'Late', 'Overdue at end', 'Follow-ups', 'Converted', 'Client work', 'SEO updates', 'Media'].map((c): [string, Kind] => [c, 'number']);
    return {
      title: 'Team and tasks',
      stats: [
        stat('Tasks created', t.summary.tasksAssigned), stat('Tasks completed', t.summary.tasksCompleted),
        stat('On time', t.summary.onTimeRate, 'percent', `${t.summary.onTime} on time, ${t.summary.late} late`),
        stat('People', t.summary.people), stat('People added', joined),
      ],
      tables: [
        table('By team', [['Team', 'text'], ...cols], t.teams.map((x) => [x.name, ...keys.map((k) => x[k])])),
        table('By person', [['Person', 'text'], ...cols], t.people.map((x) => [x.name, ...keys.map((k) => x[k])])),
      ],
      notes: ['Shared work counts for each person on it, and people can be in more than one team, so these tables can add up to more than the totals.'],
    };
  }
}

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports/business')
@RequireAny('reports.view.all')
export class BusinessReportController {
  constructor(private svc: BusinessReportService) {}

  @Get() get(@CurrentUser() u: AuthUser, @Query() q: BusinessQuery) { return this.svc.build(u, q.period, q.month); }
}
