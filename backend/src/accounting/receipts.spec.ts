import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthUser } from '../common/current-user';
import { ReceiptDto } from './dto';
import { ReceiptsService } from './receipts.service';
import { DEFAULT_SETTINGS, nextInvoiceSequence, invoicePrefix, receiptPrefix, ReceiptRow, shapeReceipt } from './shared';

const items = [
  { description: 'Digital Marketing Service\n( Meta Ads & Google Ads )', hsn: '998365', qty: 1, unit: 'per month', rate: 40000 },
  { description: 'Web site Designing', hsn: '998366', qty: 1, unit: '', rate: 10000 },
  { description: 'Lead support', hsn: '998367', qty: 1, unit: 'per month', rate: 35000 },
];
const dto = (): ReceiptDto => ({ date: '2026-11-28', clientName: ' Test Client ', clientDetails: { stateCode: '29' }, items });
const row = (over: object = {}) => ({ id: 'r1', number: '2026-27/N2', date: new Date('2026-11-28'), clientName: 'Test Client', clientDetails: {}, items, cancelled: false, ...over }) as unknown as ReceiptRow;

function setup(found: { receipts?: string[]; invoices?: string[]; files?: string[] } = {}) {
  const prisma = {
    acctPurchaseReceipt: {
      findMany: jest.fn().mockResolvedValue((found.receipts ?? []).map((number) => ({ number }))),
      findUnique: jest.fn().mockResolvedValue(row()),
      create: jest.fn(({ data }) => Promise.resolve(row(data))),
      update: jest.fn(({ data }) => Promise.resolve(row(Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))))),
    },
    acctInvoice: {
      findMany: jest.fn().mockResolvedValue((found.invoices ?? []).map((number) => ({ number }))),
      count: jest.fn(({ where }) => Promise.resolve((found.invoices ?? []).includes(where.number) ? 1 : 0)),
    },
    acctInvoiceFile: { findMany: jest.fn().mockResolvedValue((found.files ?? []).map((invoiceNumber) => ({ invoiceNumber }))) },
  };
  const audit = { record: jest.fn() };
  const svc = new ReceiptsService(prisma as never, audit as never, { settings: () => Promise.resolve(DEFAULT_SETTINGS) } as never);
  return { svc, prisma, audit };
}
const user = { id: 'u1' } as AuthUser;

describe('purchase receipt numbers', () => {
  it('uses an N series per financial year', () => {
    expect(receiptPrefix(DEFAULT_SETTINGS, '2026-11-28')).toBe('2026-27/N');
    expect(receiptPrefix(DEFAULT_SETTINGS, '2027-04-01')).toBe('2027-28/N');
    expect(receiptPrefix({ invoicePrefix: 'PRS', fyStartMonth: 4 }, '2026-11-28')).toBe('PRS/2026-27/N');
  });

  it('starts at N1 and continues from the highest number, wherever it was used', async () => {
    expect(await setup().svc.nextNumber('2026-11-28')).toEqual({ number: '2026-27/N1' });
    expect(await setup({ receipts: ['2026-27/N9', '2026-27/N10'] }).svc.nextNumber('2026-11-28')).toEqual({ number: '2026-27/N11' });
    expect(await setup({ receipts: ['2026-27/N1'], invoices: ['2026-27/N2'], files: ['2026-27/N3'] }).svc.nextNumber('2026-11-28')).toEqual({ number: '2026-27/N4' });
  });

  it('never moves the tax invoice series', () => {
    expect(nextInvoiceSequence(invoicePrefix(DEFAULT_SETTINGS, '2026-11-28'), ['2026-27/14', '2026-27/N99'])).toBe('2026-27/15');
  });
});

describe('purchase receipts', () => {
  it('totals the items with no GST, even for a buyer in another state', () => {
    expect(shapeReceipt(row())).toMatchObject({ date: '2026-11-28', total: 85000 });
    expect(shapeReceipt(row({ clientDetails: { stateCode: '33' } })).total).toBe(85000);
  });

  it('saves with the next number and records it', async () => {
    const { svc, prisma, audit } = setup({ receipts: ['2026-27/N2'] });
    expect(await svc.create(user, dto())).toMatchObject({ number: '2026-27/N3', clientName: 'Test Client', total: 85000 });
    expect(prisma.acctPurchaseReceipt.create.mock.calls[0][0].data).toMatchObject({ createdById: 'u1', clientName: 'Test Client' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'accounting.receipt_created' }));
  });

  it('refuses a number already used by an invoice or another receipt', async () => {
    const taken = setup({ invoices: ['2026-27/14'] });
    await expect(taken.svc.create(user, { ...dto(), number: '2026-27/14' })).rejects.toThrow('already used by an invoice');
    expect(taken.prisma.acctPurchaseReceipt.create).not.toHaveBeenCalled();
    const clash = setup();
    clash.prisma.acctPurchaseReceipt.create.mockRejectedValue({ code: 'P2002' });
    await expect(clash.svc.create(user, { ...dto(), number: '2026-27/N2' })).rejects.toThrow('Receipt number 2026-27/N2 is already used');
  });

  it('cancels without touching anything else', async () => {
    const { svc, prisma, audit } = setup();
    expect(await svc.update(user, 'r1', { cancelled: true })).toMatchObject({ cancelled: true, total: 85000 });
    const { data } = prisma.acctPurchaseReceipt.update.mock.calls[0][0];
    expect(Object.entries(data).filter(([, v]) => v !== undefined)).toEqual([['cancelled', true]]);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'accounting.receipt_cancelled' }));
  });

  it('checks what is sent', async () => {
    const errors = async (over: object) => (await validate(plainToInstance(ReceiptDto, { ...dto(), ...over }))).map((e) => e.property);
    expect(await errors({})).toEqual([]);
    expect(await errors({ items: [] })).toEqual(['items']);
    expect(await errors({ clientName: '' })).toEqual(['clientName']);
    expect(await errors({ number: '2026 27' })).toEqual(['number']);
  });
});
