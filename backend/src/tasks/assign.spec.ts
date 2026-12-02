import { ForbiddenException } from '@nestjs/common';
import { doneMonthWhere, TasksService } from './tasks';

// Who may put other people on a task.
describe('TasksService assigning work', () => {
  const prisma = { user: { count: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.length) } };
  const access = { teamMemberIds: jest.fn(async () => ['me', 'teammate']) };
  const svc = new TasksService(prisma as never, access as never, {} as never, {} as never, {} as never);
  const assign = (perms: string[], ids: string[]) =>
    (svc as unknown as { assertCanAssignTo: (u: unknown, ids: string[]) => Promise<void> }).assertCanAssignTo({ id: 'me', permissions: new Set(perms) }, ids);

  it('lets anyone assign work to themselves', async () => {
    await expect(assign([], ['me'])).resolves.toBeUndefined();
  });
  it('stops people without a permission from assigning others', async () => {
    await expect(assign([], ['teammate'])).rejects.toThrow(ForbiddenException);
  });
  it('keeps create-for-others to the own team', async () => {
    await expect(assign(['tasks.create_for_others'], ['teammate'])).resolves.toBeUndefined();
    await expect(assign(['tasks.create_for_others'], ['stranger'])).rejects.toThrow('members of your team');
  });
  it('lets assign-anyone assign anyone in the organisation', async () => {
    await expect(assign(['tasks.assign.anyone'], ['stranger', 'teammate'])).resolves.toBeUndefined();
  });
  it('still lets manage-all assign anyone', async () => {
    await expect(assign(['tasks.manage.all'], ['stranger'])).resolves.toBeUndefined();
  });
});

describe('Done resets each month', () => {
  it('keeps every unfinished task, and only done tasks finished that month (India time)', () => {
    const w = doneMonthWhere('2026-12') as { OR: [unknown, { status: string; OR: { completedAt?: { gte: Date; lt: Date } }[] }] };
    expect(w.OR[0]).toEqual({ status: { not: 'DONE' } });
    const r = w.OR[1].OR[0].completedAt!;
    expect(r.gte.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(r.lt.toISOString()).toBe('2026-12-31T18:30:00.000Z');
    expect((doneMonthWhere('2026-12') as { OR: { OR?: { completedAt: unknown }[] }[] }).OR[1].OR![1]).toMatchObject({ completedAt: null });
  });
});

describe('Done month in the task filters', () => {
  it('accepts YYYY-MM only', async () => {
    const { plainToInstance } = await import('class-transformer');
    const { validate } = await import('class-validator');
    const { TaskQuery } = await import('./tasks');
    const bad = async (doneMonth: string) => (await validate(plainToInstance(TaskQuery, { doneMonth }))).length > 0;
    expect(await bad('2026-12')).toBe(false);
    expect(await bad('2026-01')).toBe(false);
    expect(await bad('2026-13')).toBe(true);
    expect(await bad('dddd-12')).toBe(true);
    expect(await bad('2026-1')).toBe(true);
  });
});
