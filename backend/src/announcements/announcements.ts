import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { AuditService } from '../common/audit.service';
import { AuthUser, CurrentUser } from '../common/current-user';
import { PrismaService } from '../prisma/prisma.service';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class AnnouncementDto {
  @Transform(trim) @IsString() @MinLength(1, { message: 'Add a title' }) @MaxLength(120) title: string;
  @Transform(trim) @IsString() @MinLength(1, { message: 'Write the message' }) @MaxLength(5000) message: string;
  /** Who it goes to. Left out, it goes to everyone. */
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one person' }) @ArrayMaxSize(2000) @IsUUID('all', { each: true }) userIds?: string[];
}

const sender = { select: { id: true, fullName: true } } as const;
/** Ties the alert in the bell to its announcement. */
const linkTo = (id: string) => `/announcements?open=${id}`;

/**
 * Messages from a Super Admin to everyone, which each person has to acknowledge. Who must acknowledge
 * is fixed when it is sent: everyone active at that moment, except the sender.
 */
@Injectable()
export class AnnouncementsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  /** Super Admins only, whatever permissions other roles are given. */
  private assertSuperAdmin(u: AuthUser) {
    if (!u.roleKeys.includes('super_admin')) throw new ForbiddenException('Announcements are for Super Admins only');
  }

  private audience(u: AuthUser) {
    return { isActive: true, deletedAt: null, email: { not: 'system@prisim.internal' }, id: { not: u.id } };
  }

  async send(u: AuthUser, dto: AnnouncementDto) {
    this.assertSuperAdmin(u);
    const chosen = dto.userIds ? [...new Set(dto.userIds)] : null;
    // Both must hold, so choosing people never lets in anyone outside the audience (such as the sender).
    const people = await this.prisma.user.findMany({ where: { AND: [this.audience(u), ...(chosen ? [{ id: { in: chosen } }] : [])] }, select: { id: true } });
    // Someone chosen who can't receive it (deactivated or removed since the page loaded, or the sender):
    // stop, rather than quietly leave them out.
    if (chosen && people.length !== chosen.length) throw new BadRequestException('Some of the people chosen can no longer receive announcements. Refresh the page and choose again.');
    if (!people.length) throw new BadRequestException('There is no one else to send this to yet');
    // All or nothing: nobody is left out because something failed halfway.
    const a = await this.prisma.$transaction(async (tx) => {
      const created = await tx.announcement.create({
        data: { title: dto.title, message: dto.message, senderId: u.id, recipients: { createMany: { data: people.map((p) => ({ userId: p.id })) } } },
      });
      await tx.notification.createMany({
        data: people.map((p) => ({ userId: p.id, type: 'announcement', title: dto.title, body: dto.message.slice(0, 300), link: linkTo(created.id) })),
      });
      return created;
    });
    await this.audit.record({ actorId: u.id, action: 'announcement.sent', entityType: 'announcement', entityId: a.id, after: { title: a.title, recipients: people.length, everyone: !chosen } });
    return { id: a.id, recipients: people.length };
  }

  /** What this person still has to acknowledge, oldest first. Also sent with every team chat check, so it must stay quick. */
  async pending(userId: string) {
    const rows = await this.prisma.announcementRecipient.findMany({
      where: { userId, acknowledgedAt: null, announcement: { withdrawnAt: null } },
      select: { announcement: { select: { id: true, title: true, message: true, createdAt: true, sender } } },
      orderBy: { announcement: { createdAt: 'asc' } }, take: 20,
    });
    return rows.map((r) => r.announcement);
  }

  async acknowledge(u: AuthUser, id: string) {
    const mine = await this.prisma.announcementRecipient.count({ where: { announcementId: id, userId: u.id } });
    if (!mine) throw new NotFoundException('Announcement not found');
    // Only the first time counts, so acknowledging again never changes the recorded time.
    await this.prisma.announcementRecipient.updateMany({
      where: { announcementId: id, userId: u.id, acknowledgedAt: null, announcement: { withdrawnAt: null } }, data: { acknowledgedAt: new Date() },
    });
    await this.prisma.notification.updateMany({ where: { userId: u.id, type: 'announcement', link: linkTo(id), readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  /** Announcements this person has been sent, for reading again. */
  async mine(u: AuthUser) {
    const rows = await this.prisma.announcementRecipient.findMany({
      where: { userId: u.id, announcement: { withdrawnAt: null } },
      select: { acknowledgedAt: true, announcement: { select: { id: true, title: true, message: true, createdAt: true, sender } } },
      orderBy: { announcement: { createdAt: 'desc' } }, take: 100,
    });
    return rows.map((r) => ({ ...r.announcement, acknowledgedAt: r.acknowledgedAt }));
  }

  /** Who an announcement can go to: everyone with an active account except the sender. */
  async people(u: AuthUser) {
    this.assertSuperAdmin(u);
    const rows = await this.prisma.user.findMany({
      where: this.audience(u), orderBy: { fullName: 'asc' },
      select: { id: true, fullName: true, team: { select: { name: true } }, teamMemberships: { select: { team: { select: { name: true } } } }, roles: { select: { role: { select: { name: true } } } } },
    });
    return rows.map((p) => ({
      id: p.id, name: p.fullName, roles: p.roles.map((r) => r.role.name),
      teams: [...new Set([...(p.team ? [p.team.name] : []), ...p.teamMemberships.map((m) => m.team.name)])],
    }));
  }

  /** Everything sent, with who has and hasn't acknowledged it. */
  async sent(u: AuthUser) {
    this.assertSuperAdmin(u);
    const [audience, rows] = await Promise.all([
      this.prisma.user.count({ where: this.audience(u) }),
      this.prisma.announcement.findMany({
        include: { sender, recipients: { select: { acknowledgedAt: true, user: { select: { id: true, fullName: true, isActive: true, deletedAt: true } } } } },
        orderBy: { createdAt: 'desc' }, take: 50,
      }),
    ]);
    return {
      audience,
      items: rows.map(({ recipients, ...a }) => ({
        ...a,
        // Someone who left without acknowledging never can, so they aren't waited for.
        recipients: recipients.filter((r) => r.acknowledgedAt || (r.user.isActive && !r.user.deletedAt))
          .map((r) => ({ id: r.user.id, name: r.user.fullName, acknowledgedAt: r.acknowledgedAt }))
          .sort((x, y) => x.name.localeCompare(y.name)),
      })),
    };
  }

  /** Stops asking anyone to acknowledge it and removes it from their alerts. The record and who had acknowledged stay. */
  async withdraw(u: AuthUser, id: string) {
    this.assertSuperAdmin(u);
    const a = await this.prisma.announcement.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Announcement not found');
    if (a.withdrawnAt) return { ok: true };
    await this.prisma.$transaction([
      this.prisma.announcement.update({ where: { id }, data: { withdrawnAt: new Date() } }),
      this.prisma.notification.deleteMany({ where: { type: 'announcement', link: linkTo(id) } }),
    ]);
    await this.audit.record({ actorId: u.id, action: 'announcement.withdrawn', entityType: 'announcement', entityId: id, before: { title: a.title } });
    return { ok: true };
  }
}

// Open to everyone signed in: people only ever reach their own announcements. The service limits
// sending, withdrawing and seeing who acknowledged to Super Admins.
@ApiTags('Announcements')
@ApiBearerAuth()
@Controller('announcements')
export class AnnouncementsController {
  constructor(private svc: AnnouncementsService) {}

  @Get('pending') pending(@CurrentUser() u: AuthUser) { return this.svc.pending(u.id); }
  @Get('people') people(@CurrentUser() u: AuthUser) { return this.svc.people(u); }
  @Get('mine') mine(@CurrentUser() u: AuthUser) { return this.svc.mine(u); }
  @Get() sent(@CurrentUser() u: AuthUser) { return this.svc.sent(u); }
  @Post() send(@CurrentUser() u: AuthUser, @Body() dto: AnnouncementDto) { return this.svc.send(u, dto); }
  @Post(':id/acknowledge') acknowledge(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.acknowledge(u, id); }
  @Post(':id/withdraw') withdraw(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.withdraw(u, id); }
}

@Module({ providers: [AnnouncementsService], controllers: [AnnouncementsController], exports: [AnnouncementsService] })
export class AnnouncementsModule {}
