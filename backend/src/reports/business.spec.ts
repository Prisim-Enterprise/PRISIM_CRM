import { REQUIRED_PERMS } from '../common/current-user';
import { BusinessReportController, invoiceFigures, InvoiceDoc } from './business';
import { reportPeriod } from './period';

const dates = (...args: Parameters<typeof reportPeriod>) => { const { from, to, next } = reportPeriod(...args); return [from, to, next]; };

describe('reportPeriod', () => {
  it('month, including leap years and December', () => {
    expect(reportPeriod('month', '2026-11', 4)).toMatchObject({ from: '2026-11-01', to: '2026-11-30', months: ['2026-11'], label: 'November 2026' });
    expect(dates('month', '2028-02', 4)).toEqual(['2028-02-01', '2028-02-29', '2028-03-01']);
    expect(dates('month', '2026-12', 4)).toEqual(['2026-12-01', '2026-12-31', '2027-01-01']);
  });

  it('quarters follow the financial year', () => {
    expect(reportPeriod('quarter', '2026-11', 4)).toMatchObject({ from: '2026-10-01', to: '2026-12-31', label: 'Q3 of FY 2026-27 (October – December 2026)' });
    expect(reportPeriod('quarter', '2027-03', 4)).toMatchObject({ from: '2027-01-01', to: '2027-03-31', label: 'Q4 of FY 2026-27 (January – March 2027)' });
    expect(reportPeriod('quarter', '2027-04', 4).label).toContain('Q1 of FY 2027-28');
    // A year starting in February: its last quarter crosses the new year.
    expect(reportPeriod('quarter', '2027-01', 2)).toMatchObject({ months: ['2026-11', '2026-12', '2027-01'], label: 'Q4 of FY 2026-27 (November 2026 – January 2027)' });
  });

  it('three months end with the chosen month, across a new year too', () => {
    expect(reportPeriod('three_months', '2026-11', 4).months).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(reportPeriod('three_months', '2027-01', 4)).toMatchObject({ from: '2026-11-01', to: '2027-01-31', label: '3 months, November 2026 – January 2027' });
  });

  it('calendar year and financial year are different periods', () => {
    expect(dates('year', '2026-11', 4)).toEqual(['2026-01-01', '2026-12-31', '2027-01-01']);
    expect(reportPeriod('financial_year', '2026-11', 4)).toMatchObject({ from: '2026-04-01', to: '2027-03-31', label: 'financial year 2026-27 (April 2026 – March 2027)' });
    expect(dates('financial_year', '2026-03', 4)).toEqual(['2025-04-01', '2026-03-31', '2026-04-01']);
    expect(dates('financial_year', '2026-05', 1)).toEqual(['2026-01-01', '2026-12-31', '2027-01-01']);
  });
});

describe('invoiceFigures', () => {
  const doc = (over: Partial<InvoiceDoc>): InvoiceDoc => ({ number: '1', clientId: null, clientName: 'A', date: '2026-11-10', dueDate: '2026-11-20', total: 1000, payments: [], ...over });

  it('shows how things stood at the end: later invoices and payments are left out', () => {
    const docs = [
      doc({ payments: [{ amount: 300, date: '2026-11-30' }, { amount: 700, date: '2026-12-01' }] }),
      doc({ date: '2026-10-31', total: 500 }),
      doc({ date: '2026-12-01', total: 9999 }),
    ];
    expect(invoiceFigures(docs, '2026-11-01', '2026-11-30', '2026-11-30')).toMatchObject({ invoiced: 1000, outstanding: 1200, overdue: 1200, overdueCount: 2 });
    expect(invoiceFigures(docs, '2026-12-01', '2026-12-31', '2026-12-31')).toMatchObject({ invoiced: 9999, outstanding: 10499 });
  });

  it('is not overdue on its due date, or without one; undated payments always count', () => {
    const docs = [doc({ dueDate: '2026-11-30' }), doc({ dueDate: null }), doc({ dueDate: '2026-11-11', payments: [{ amount: 1000, date: null }] })];
    expect(invoiceFigures(docs, '2026-11-01', '2026-11-30', '2026-11-30')).toMatchObject({ outstanding: 2000, overdue: 0, overdueCount: 0 });
  });
});

it('the business report needs organisation-wide report access', () => {
  expect(Reflect.getMetadata(REQUIRED_PERMS, BusinessReportController)).toEqual(['reports.view.all']);
});
