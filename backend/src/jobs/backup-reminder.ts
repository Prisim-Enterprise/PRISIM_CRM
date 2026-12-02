import { Injectable, Logger } from '@nestjs/common';
import { APP_TZ } from '../common/time';
import { PrismaService } from '../prisma/prisma.service';

// Once a month, Super Admins are reminded to back up the CRM's database. The Supabase Free plan
// makes no backups of its own.

/** integration_configs row holding the last month reminded (state.lastMonth, "2026-12"). */
export const BACKUP_REMINDER_KEY = 'backup_reminder';
export const BACKUP_REMINDER_TYPE = 'backup.reminder';
/** Day of the month it is sent: the 30th, or the last day of a shorter month (February). */
export const REMINDER_DAY = 30;
/** Local hour it is sent from, so it arrives during the working day. */
export const REMINDER_HOUR = 10;

/** The date and hour in the business timezone. */
export function localParts(now: Date, tz = APP_TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) };
}

/**
 * The month ("2026-12") a reminder is due for at this moment, or null. It is due from 10:00 on the
 * 30th (or the month's last day, if shorter). If the scheduler missed that day, it is still sent later
 * that month, but never twice for one month.
 */
export function backupReminderDue(now: Date, lastMonth: string | null | undefined, tz = APP_TZ): string | null {
  const { year, month, day, hour } = localParts(now, tz);
  const key = `${year}-${String(month).padStart(2, '0')}`;
  if (key === lastMonth) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const reminderDay = Math.min(REMINDER_DAY, lastDay);
  if (day < reminderDay || (day === reminderDay && hour < REMINDER_HOUR)) return null;
  return key;
}

@Injectable()
export class BackupReminder {
  private log = new Logger('BackupReminder');
  constructor(private prisma: PrismaService) {}

  /** Sends this month's reminder if it is due. Returns how many Super Admins were reminded. */
  async run(now = new Date()) {
    const row = await this.prisma.integrationConfig.findUnique({ where: { key: BACKUP_REMINDER_KEY } });
    const lastMonth = (row?.state as { lastMonth?: string } | null)?.lastMonth ?? null;
    const month = backupReminderDue(now, lastMonth);
    if (!month) return 0;
    await this.prisma.integrationConfig.upsert({ where: { key: BACKUP_REMINDER_KEY }, create: { key: BACKUP_REMINDER_KEY, enabled: true }, update: {} });
    const admins = await this.prisma.user.findMany({
      where: { isActive: true, deletedAt: null, roles: { some: { role: { key: 'super_admin' } } } }, select: { id: true },
    });
    const monthName = new Date(`${month}-15T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    // Claiming the month and creating the alerts happen together: if two ticks overlap, only one sends,
    // and a failure leaves the month unclaimed so the next tick tries again.
    const sent = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.$executeRaw`
        UPDATE "integration_configs" SET "state" = jsonb_build_object('lastMonth', ${month}::text, 'sentAt', to_jsonb(now())), "updatedAt" = now()
        WHERE "key" = ${BACKUP_REMINDER_KEY} AND ("state"->>'lastMonth' IS DISTINCT FROM ${month}::text)`;
      if (claimed !== 1) return 0;
      await tx.notification.createMany({
        data: admins.map((a) => ({
          userId: a.id, type: BACKUP_REMINDER_TYPE, title: `Monthly CRM backup due (${monthName})`,
          body: 'Take a backup of the CRM database today and keep it somewhere safe and private. The Supabase Free plan does not make backups automatically.',
        })),
      });
      return admins.length;
    });
    if (sent) this.log.log(`Backup reminder for ${month} sent to ${sent} Super Admin(s)`);
    return sent;
  }
}
