import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthUser } from '../common/current-user';
import { ALL_PERMISSIONS } from '../common/permissions';
import { AnnouncementDto, AnnouncementsService } from './announcements';

const person = (id: string, roleKeys: string[], permissions: string[] = []) => ({ id, roleKeys, permissions: new Set(permissions) }) as unknown as AuthUser;
const boss = person('boss', ['super_admin']);
/** Every permission there is, but not a Super Admin. */
const admin = person('admin', ['admin'], ALL_PERMISSIONS);

function setup(people = ['a', 'b']) {
  const prisma = {
    user: { findMany: jest.fn().mockResolvedValue(people.map((id) => ({ id }))), count: jest.fn().mockResolvedValue(people.length) },
    announcement: {
      create: jest.fn(({ data }) => Promise.resolve({ id: 'n1', ...data })), update: jest.fn(),
      findUnique: jest.fn().mockResolvedValue({ id: 'n1', title: 'T', withdrawnAt: null }), findMany: jest.fn().mockResolvedValue([]),
    },
    announcementRecipient: { count: jest.fn().mockResolvedValue(1), updateMany: jest.fn() },
    notification: { createMany: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn((x) => (typeof x === 'function' ? x(prisma) : Promise.all(x))),
  };
  const audit = { record: jest.fn() };
  return { svc: new AnnouncementsService(prisma as never, audit as never), prisma, audit };
}

describe('announcements', () => {
  it('only Super Admins can send, withdraw or see who acknowledged, whatever permissions others have', async () => {
    const { svc, prisma } = setup();
    await expect(svc.send(admin, { title: 'T', message: 'M' })).rejects.toThrow(ForbiddenException);
    await expect(svc.withdraw(admin, 'n1')).rejects.toThrow(ForbiddenException);
    await expect(svc.sent(admin)).rejects.toThrow(ForbiddenException);
    expect(prisma.announcement.create).not.toHaveBeenCalled();
    expect(prisma.announcement.update).not.toHaveBeenCalled();
    expect(prisma.announcement.findMany).not.toHaveBeenCalled();
  });

  it('goes to every active person except the sender, with an alert each', async () => {
    const { svc, prisma, audit } = setup();
    expect(await svc.send(boss, { title: 'T', message: 'M' })).toEqual({ id: 'n1', recipients: 2 });
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({ isActive: true, deletedAt: null, email: { not: 'system@prisim.internal' }, id: { not: 'boss' } });
    expect(prisma.announcement.create.mock.calls[0][0].data.recipients.createMany.data).toEqual([{ userId: 'a' }, { userId: 'b' }]);
    expect(prisma.notification.createMany.mock.calls[0][0].data.map((n: { userId: string; link: string }) => [n.userId, n.link])).toEqual([['a', '/announcements?open=n1'], ['b', '/announcements?open=n1']]);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'announcement.sent' }));
  });

  it('refuses when there is no one to send to', async () => {
    await expect(setup([]).svc.send(boss, { title: 'T', message: 'M' })).rejects.toThrow('no one else');
  });

  it('people acknowledge only for themselves, once, and not after it is withdrawn', async () => {
    const { svc, prisma } = setup();
    await svc.acknowledge(person('a', ['employee']), 'n1');
    expect(prisma.announcementRecipient.updateMany.mock.calls[0][0].where).toEqual({ announcementId: 'n1', userId: 'a', acknowledgedAt: null, announcement: { withdrawnAt: null } });
    prisma.announcementRecipient.count.mockResolvedValue(0);
    await expect(svc.acknowledge(person('stranger', ['employee']), 'n1')).rejects.toThrow('not found');
    expect(prisma.announcementRecipient.updateMany).toHaveBeenCalledTimes(1);
  });

  it('withdrawing removes the alerts but keeps the record', async () => {
    const { svc, prisma } = setup();
    await svc.withdraw(boss, 'n1');
    expect(prisma.announcement.update.mock.calls[0][0].data.withdrawnAt).toBeInstanceOf(Date);
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({ where: { type: 'announcement', link: '/announcements?open=n1' } });
  });

  it('needs a title and a message, not just spaces', async () => {
    const errors = async (o: object) => (await validate(plainToInstance(AnnouncementDto, { title: 'T', message: 'M', ...o }))).map((e) => e.property);
    expect(await errors({})).toEqual([]);
    expect(await errors({ title: '   ' })).toEqual(['title']);
    expect(await errors({ message: ' \n ' })).toEqual(['message']);
    expect(await errors({ title: 'x'.repeat(121), message: 'x'.repeat(5001) })).toEqual(['title', 'message']);
  });
});
