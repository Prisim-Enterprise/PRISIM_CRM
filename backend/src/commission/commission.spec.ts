import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthUser } from '../common/current-user';
import { ALL_PERMISSIONS } from '../common/permissions';
import { CommissionDto, commissionAmount, CommissionService, RATES } from './commission';

const person = (id: string, roleKeys: string[], permissions: string[] = []) => ({ id, roleKeys, permissions: new Set(permissions) }) as unknown as AuthUser;
const boss = person('boss', ['super_admin']);
/** Every permission there is, but not a Super Admin. */
const admin = person('admin', ['admin'], ALL_PERMISSIONS);
const viewer = person('sam', ['employee']);
const dto = (over: Partial<CommissionDto> = {}): CommissionDto => ({ clientId: 'c1', salespersonId: 'sam', source: 'META_ADS', kind: 'CLIENT', dealDate: '2026-12-01', dealValue: 100000, ...over });

function setup({ viewers = ['sam'], clash = false } = {}) {
  const row = (data: Record<string, unknown>) => ({ id: 'k1', client: { name: 'C' }, salesperson: { fullName: 'S' }, lead: null, createdBy: null, dealDate: new Date('2026-12-01'), paidOn: null, ...data });
  const prisma = {
    commissionViewer: {
      findUnique: jest.fn(({ where }) => Promise.resolve(viewers.includes(where.userId) ? { userId: where.userId } : null)),
      findMany: jest.fn().mockResolvedValue([]), deleteMany: jest.fn(), createMany: jest.fn(),
    },
    commission: {
      findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(clash ? { id: 'other' } : null),
      findUnique: jest.fn().mockResolvedValue({ id: 'k1', source: 'META_ADS', rate: 5, amount: 5000, status: 'PENDING' }),
      create: jest.fn(({ data }) => Promise.resolve(row(data))), update: jest.fn(({ data }) => Promise.resolve(row(data))), delete: jest.fn(),
    },
    client: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
    user: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
    lead: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((x: unknown[]) => Promise.all(x)),
  };
  const audit = { record: jest.fn() };
  return { svc: new CommissionService(prisma as never, audit as never), prisma, audit };
}

describe('commission rates', () => {
  it('ads 5%, direct 10%, on the value before GST', () => {
    expect(RATES).toEqual({ META_ADS: 5, GOOGLE_ADS: 5, DIRECT: 10 });
    expect(commissionAmount(100000, 5)).toBe(5000);
    expect(commissionAmount(100000, 10)).toBe(10000);
    expect(commissionAmount(12345.67, 5)).toBe(617.28);
  });
});

describe('commission access', () => {
  it('Super Admins manage; people they add may only view; everyone else, even an Admin with every permission, is refused', async () => {
    const { svc } = setup();
    expect(await svc.access(boss)).toEqual({ canView: true, canManage: true });
    expect(await svc.access(viewer)).toEqual({ canView: true, canManage: false });
    expect(await svc.access(admin)).toEqual({ canView: false, canManage: false });
    await expect(svc.list(admin, {})).rejects.toThrow(ForbiddenException);
  });

  it('people added see only their own, whatever they ask for', async () => {
    const { svc, prisma } = setup();
    await svc.list(viewer, { salespersonId: 'someone-else' });
    expect(prisma.commission.findMany.mock.calls[0][0].where.salespersonId).toBe('sam');
    await svc.list(boss, { salespersonId: 'someone-else' });
    expect(prisma.commission.findMany.mock.calls[1][0].where.salespersonId).toBe('someone-else');
  });

  it('only Super Admins can add, change, delete, see the form options or choose who has access', async () => {
    const { svc, prisma } = setup();
    for (const u of [viewer, admin]) {
      await expect(svc.create(u, dto())).rejects.toThrow(ForbiddenException);
      await expect(svc.update(u, 'k1', dto())).rejects.toThrow(ForbiddenException);
      await expect(svc.remove(u, 'k1')).rejects.toThrow(ForbiddenException);
      await expect(svc.options(u)).rejects.toThrow(ForbiddenException);
      await expect(svc.setViewers(u, { userIds: [] })).rejects.toThrow(ForbiddenException);
    }
    expect(prisma.commission.create).not.toHaveBeenCalled();
    expect(prisma.commission.delete).not.toHaveBeenCalled();
  });
});

describe('recording commission', () => {
  it('works out the rate and amount from how the deal came in', async () => {
    const { svc, prisma } = setup();
    expect(await svc.create(boss, dto({ source: 'DIRECT', dealValue: 50000 }))).toMatchObject({ rate: 10, amount: 5000, status: 'PENDING' });
    expect(prisma.commission.create.mock.calls[0][0].data).toMatchObject({ rate: 10, amount: 5000, createdById: 'boss', period: null });
  });

  it('keeps the recorded rate on edits, unless how the deal came in changes', async () => {
    const { svc, prisma } = setup();
    prisma.commission.findUnique.mockResolvedValue({ id: 'k1', source: 'META_ADS', rate: 4, amount: 4000, status: 'PENDING' });
    await svc.update(boss, 'k1', dto({ dealValue: 200000 }));
    expect(prisma.commission.update.mock.calls[0][0].data).toMatchObject({ rate: 4, amount: 8000 });
    await svc.update(boss, 'k1', dto({ source: 'DIRECT', dealValue: 200000 }));
    expect(prisma.commission.update.mock.calls[1][0].data).toMatchObject({ rate: 10, amount: 20000 });
  });

  it('a monthly commission needs its month; paid needs the date', async () => {
    const { svc } = setup();
    await expect(svc.create(boss, dto({ kind: 'MONTHLY' }))).rejects.toThrow('Choose the month');
    await expect(svc.create(boss, dto({ status: 'PAID' }))).rejects.toThrow('date it was paid');
  });

  it('refuses a second client commission, or a second for the same month, but allows several deals', async () => {
    await expect(setup({ clash: true }).svc.create(boss, dto())).rejects.toThrow('already has a client commission');
    await expect(setup({ clash: true }).svc.create(boss, dto({ kind: 'MONTHLY', period: '2026-12' }))).rejects.toThrow('for 2026-12');
    const { svc, prisma } = setup({ clash: true });
    await svc.create(boss, dto({ kind: 'DEAL' }));
    expect(prisma.commission.findFirst).not.toHaveBeenCalled();
  });

  it('checks what is sent', async () => {
    const errors = async (o: object) => (await validate(plainToInstance(CommissionDto, { ...dto(), clientId: '11111111-1111-4111-8111-111111111111', salespersonId: '11111111-1111-4111-8111-111111111111', ...o }))).map((e) => e.property);
    expect(await errors({})).toEqual([]);
    expect(await errors({ dealValue: 0 })).toEqual(['dealValue']);
    expect(await errors({ source: 'TELEVISION' })).toEqual(['source']);
    expect(await errors({ period: '2026-13' })).toEqual(['period']);
  });
});
