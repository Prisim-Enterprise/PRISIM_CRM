import { backupReminderDue, BackupReminder } from './backup-reminder';

// India time: 10:00 IST is 04:30 UTC.
const ist = (local: string) => new Date(`${local}+05:30`);
const IN = 'Asia/Kolkata';

describe('backupReminderDue', () => {
  it('is due from 10:00 on the 30th', () => {
    expect(backupReminderDue(ist('2026-12-30T09:59:00'), null, IN)).toBeNull();
    expect(backupReminderDue(ist('2026-12-30T10:00:00'), null, IN)).toBe('2026-12');
    expect(backupReminderDue(ist('2026-12-29T23:59:00'), null, IN)).toBeNull();
  });

  it('uses India time, not UTC: 30 Dec 01:00 IST is still 29 Dec in UTC', () => {
    expect(backupReminderDue(ist('2026-12-30T10:30:00'), null, IN)).toBe('2026-12');
    expect(backupReminderDue(new Date('2026-12-30T04:29:00Z'), null, IN)).toBeNull();
  });

  it('in February, the last day instead', () => {
    expect(backupReminderDue(ist('2027-02-27T12:00:00'), null, IN)).toBeNull();
    expect(backupReminderDue(ist('2027-02-28T10:00:00'), null, IN)).toBe('2027-02');
    expect(backupReminderDue(ist('2028-02-28T12:00:00'), null, IN)).toBeNull(); // leap year
    expect(backupReminderDue(ist('2028-02-29T10:00:00'), null, IN)).toBe('2028-02');
  });

  it('only once a month, and catches up on the 31st if the 30th was missed', () => {
    expect(backupReminderDue(ist('2026-12-30T15:00:00'), '2026-12', IN)).toBeNull();
    expect(backupReminderDue(ist('2026-12-31T09:00:00'), '2026-11', IN)).toBe('2026-12');
    expect(backupReminderDue(ist('2027-01-01T10:00:00'), '2026-12', IN)).toBeNull();
  });
});

describe('BackupReminder', () => {
  function setup(state: object | null, claimed = 1) {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(claimed), notification: { createMany: jest.fn() } };
    const prisma = {
      integrationConfig: { findUnique: jest.fn().mockResolvedValue(state ? { state } : null), upsert: jest.fn() },
      user: { findMany: jest.fn().mockResolvedValue([{ id: 's1' }, { id: 's2' }]) },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<number>) => fn(tx)),
    };
    return { svc: new BackupReminder(prisma as never), prisma, tx };
  }

  it('reminds every active Super Admin once, when due', async () => {
    const { svc, prisma, tx } = setup({ lastMonth: '2026-11' });
    expect(await svc.run(ist('2026-12-30T10:05:00'))).toBe(2);
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({ isActive: true, deletedAt: null, roles: { some: { role: { key: 'super_admin' } } } });
    expect(tx.notification.createMany.mock.calls[0][0].data.map((n: { userId: string; type: string }) => [n.userId, n.type])).toEqual([['s1', 'backup.reminder'], ['s2', 'backup.reminder']]);
  });

  it('does nothing before the day, or when this month was already sent', async () => {
    for (const [state, when] of [[{ lastMonth: '2026-11' }, '2026-12-29T12:00:00'], [{ lastMonth: '2026-12' }, '2026-12-30T12:00:00']] as const) {
      const { svc, prisma } = setup(state);
      expect(await svc.run(ist(when))).toBe(0);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  });

  it('sends nothing if another tick claimed the month first', async () => {
    const { svc, tx } = setup(null, 0);
    expect(await svc.run(ist('2026-12-30T10:05:00'))).toBe(0);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });
});
