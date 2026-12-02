import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException,
  Param, ParseUUIDPipe, Patch, Post, Put, Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsEnum, IsNumber, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf,
} from 'class-validator';
import { CommissionKind, CommissionSource, CommissionStatus, Prisma } from '@prisma/client';
import { AuditService } from '../common/audit.service';
import { AuthUser, CurrentUser } from '../common/current-user';
import { PrismaService } from '../prisma/prisma.service';

// Sales commission. Super Admins record what each salesperson earned and choose who may open the tab.
// Everyone they choose sees only their own commissions, and can't change anything.

/** The business rule: a deal from Meta or Google ads earns 5%; one the salesperson closed directly, 10%. */
export const RATES: Record<CommissionSource, number> = { META_ADS: 5, GOOGLE_ADS: 5, DIRECT: 10 };
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** Commission on a deal value before GST. */
export const commissionAmount = (dealValue: number, rate: number) => r2((dealValue * rate) / 100);
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00.000Z`);
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const trimOrNull = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || null : value);

export class CommissionDto {
  @IsUUID() clientId: string;
  @IsUUID() salespersonId: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() leadId?: string | null;
  @IsEnum(CommissionSource) source: CommissionSource;
  @IsEnum(CommissionKind) kind: CommissionKind;
  /** Needed for a monthly commission: the month it is for. */
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/, { message: 'Month must look like 2026-12' }) period?: string | null;
  @IsDateString() dealDate: string;
  /** Before GST. */
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01, { message: 'Enter the deal value' }) @Max(9_999_999_999) dealValue: number;
  @IsOptional() @Transform(trimOrNull) @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(1000) note?: string | null;
  @IsOptional() @IsEnum(CommissionStatus) status?: CommissionStatus;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() paidOn?: string | null;
}
export class CommissionQuery {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsUUID() salespersonId?: string;
  @IsOptional() @IsEnum(CommissionStatus) status?: CommissionStatus;
}
export class ViewersDto {
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) userIds: string[];
}

const include = {
  client: { select: { id: true, name: true } },
  salesperson: { select: { id: true, fullName: true } },
  lead: { select: { id: true, fullName: true, source: { select: { name: true } } } },
  createdBy: { select: { id: true, fullName: true } },
} satisfies Prisma.CommissionInclude;
type Row = Prisma.CommissionGetPayload<{ include: typeof include }>;
const shape = (c: Row) => ({ ...c, dealDate: iso(c.dealDate)!, paidOn: iso(c.paidOn), dealValue: Number(c.dealValue), rate: Number(c.rate), amount: Number(c.amount) });

@Injectable()
export class CommissionService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private isSuper(u: AuthUser) { return u.roleKeys.includes('super_admin'); }
  private assertSuper(u: AuthUser) { if (!this.isSuper(u)) throw new ForbiddenException('Only Super Admins can change commission'); }

  /** Whether this person may open the tab, and whether they may change it. */
  async access(u: AuthUser) {
    if (this.isSuper(u)) return { canView: true, canManage: true };
    return { canView: !!(await this.prisma.commissionViewer.findUnique({ where: { userId: u.id } })), canManage: false };
  }
  private async assertView(u: AuthUser) {
    const a = await this.access(u);
    if (!a.canView) throw new ForbiddenException('You do not have access to commission');
    return a;
  }

  /** Commissions in the dates chosen, with totals. People who aren't Super Admins only ever get their own. */
  async list(u: AuthUser, q: CommissionQuery) {
    const { canManage } = await this.assertView(u);
    const where: Prisma.CommissionWhereInput = {
      salespersonId: canManage ? q.salespersonId : u.id,
      ...(q.status ? { status: q.status } : {}),
      ...(q.from || q.to ? { dealDate: { ...(q.from ? { gte: day(q.from) } : {}), ...(q.to ? { lte: day(q.to) } : {}) } } : {}),
    };
    const items = (await this.prisma.commission.findMany({ where, include, orderBy: [{ dealDate: 'desc' }, { createdAt: 'desc' }], take: 2000 })).map(shape);
    const sum = (list: typeof items, k: 'dealValue' | 'amount') => r2(list.reduce((a, c) => a + c[k], 0));
    const paid = items.filter((c) => c.status === 'PAID');
    return {
      canManage, items,
      totals: { count: items.length, dealValue: sum(items, 'dealValue'), amount: sum(items, 'amount'), paid: sum(paid, 'amount'), pending: r2(sum(items, 'amount') - sum(paid, 'amount')) },
    };
  }

  /** What the form offers: clients, active people, and converted leads to link. */
  async options(u: AuthUser) {
    this.assertSuper(u);
    const [clients, people, leads] = await Promise.all([
      this.prisma.client.findMany({ select: { id: true, name: true, status: true }, orderBy: { name: 'asc' } }),
      this.prisma.user.findMany({ where: { isActive: true, deletedAt: null, email: { not: 'system@prisim.internal' } }, select: { id: true, fullName: true }, orderBy: { fullName: 'asc' } }),
      this.prisma.lead.findMany({
        where: { status: 'CONVERTED' }, orderBy: { updatedAt: 'desc' }, take: 500,
        select: { id: true, fullName: true, campaignName: true, source: { select: { key: true, name: true } }, assignedUser: { select: { id: true, fullName: true } } },
      }),
    ]);
    return { clients, people, leads, rates: RATES };
  }

  private async check(dto: CommissionDto, id?: string) {
    if (!(await this.prisma.client.count({ where: { id: dto.clientId } }))) throw new BadRequestException('That client does not exist');
    if (!(await this.prisma.user.count({ where: { id: dto.salespersonId, deletedAt: null } }))) throw new BadRequestException('That salesperson does not exist');
    if (dto.leadId && !(await this.prisma.lead.count({ where: { id: dto.leadId } }))) throw new BadRequestException('That lead does not exist');
    const period = dto.kind === 'MONTHLY' ? dto.period : null;
    if (dto.kind === 'MONTHLY' && !period) throw new BadRequestException('Choose the month this commission is for');
    if (dto.status === 'PAID' && !dto.paidOn) throw new BadRequestException('Enter the date it was paid');
    // The same thing can't be paid twice: one client commission per salesperson and client, one monthly commission per month.
    if (dto.kind !== 'DEAL') {
      const clash = await this.prisma.commission.findFirst({
        where: { id: id ? { not: id } : undefined, clientId: dto.clientId, salespersonId: dto.salespersonId, kind: dto.kind, ...(period ? { period } : {}) },
        select: { id: true },
      });
      if (clash) throw new ConflictException(dto.kind === 'MONTHLY' ? `This salesperson already has a commission for this client for ${period}` : 'This salesperson already has a client commission for this client');
    }
    return period ?? null;
  }

  private data(dto: CommissionDto, period: string | null, rate: number) {
    const paid = dto.status === 'PAID';
    return {
      clientId: dto.clientId, salespersonId: dto.salespersonId, leadId: dto.leadId ?? null, source: dto.source, kind: dto.kind, period,
      dealDate: day(dto.dealDate), dealValue: r2(dto.dealValue), rate, amount: commissionAmount(dto.dealValue, rate), note: dto.note ?? null,
      status: dto.status ?? 'PENDING', paidOn: paid && dto.paidOn ? day(dto.paidOn) : null,
    };
  }

  async create(u: AuthUser, dto: CommissionDto) {
    this.assertSuper(u);
    const period = await this.check(dto);
    const c = await this.prisma.commission.create({ data: { ...this.data(dto, period, RATES[dto.source]), createdById: u.id }, include });
    await this.audit.record({ actorId: u.id, action: 'commission.created', entityType: 'commission', entityId: c.id, after: { client: c.client.name, salesperson: c.salesperson.fullName, amount: Number(c.amount) } });
    return shape(c);
  }

  async update(u: AuthUser, id: string, dto: CommissionDto) {
    this.assertSuper(u);
    const before = await this.prisma.commission.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Commission not found');
    const period = await this.check(dto, id);
    // The rate recorded stays, unless how the deal came in has changed.
    const rate = dto.source === before.source ? Number(before.rate) : RATES[dto.source];
    const c = await this.prisma.commission.update({ where: { id }, data: this.data(dto, period, rate), include });
    await this.audit.record({
      actorId: u.id, action: 'commission.updated', entityType: 'commission', entityId: id,
      before: { amount: Number(before.amount), status: before.status }, after: { amount: Number(c.amount), status: c.status },
    });
    return shape(c);
  }

  async remove(u: AuthUser, id: string) {
    this.assertSuper(u);
    const c = await this.prisma.commission.findUnique({ where: { id }, include });
    if (!c) throw new NotFoundException('Commission not found');
    await this.prisma.commission.delete({ where: { id } });
    await this.audit.record({ actorId: u.id, action: 'commission.deleted', entityType: 'commission', entityId: id, before: { client: c.client.name, salesperson: c.salesperson.fullName, amount: Number(c.amount), status: c.status } });
    return { deleted: true };
  }

  /** Who may open the tab (besides Super Admins). */
  async viewers(u: AuthUser) {
    this.assertSuper(u);
    return (await this.prisma.commissionViewer.findMany({ include: { user: { select: { id: true, fullName: true, isActive: true } } } }))
      .map((v) => ({ id: v.user.id, name: v.user.fullName, active: v.user.isActive })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Replaces the list of people who may open the tab. */
  async setViewers(u: AuthUser, dto: ViewersDto) {
    this.assertSuper(u);
    const ids = [...new Set(dto.userIds)];
    const found = await this.prisma.user.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } });
    if (found.length !== ids.length) throw new BadRequestException('Some of the people chosen no longer exist. Refresh the page and choose again.');
    const before = (await this.prisma.commissionViewer.findMany({ select: { userId: true } })).map((v) => v.userId);
    await this.prisma.$transaction([
      this.prisma.commissionViewer.deleteMany({ where: { userId: { notIn: ids } } }),
      this.prisma.commissionViewer.createMany({ data: ids.filter((i) => !before.includes(i)).map((userId) => ({ userId, addedById: u.id })) }),
    ]);
    await this.audit.record({
      actorId: u.id, action: 'commission.viewers_changed', entityType: 'commission',
      after: { added: ids.filter((i) => !before.includes(i)).length, removed: before.filter((i) => !ids.includes(i)).length, total: ids.length },
    });
    return this.viewers(u);
  }
}

// Open to everyone signed in at the route level; the service decides. Super Admins manage everything,
// people they have added may only read their own, and everyone else is refused.
@ApiTags('Commission')
@ApiBearerAuth()
@Controller('commission')
export class CommissionController {
  constructor(private svc: CommissionService) {}

  @Get('access') access(@CurrentUser() u: AuthUser) { return this.svc.access(u); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: CommissionQuery) { return this.svc.list(u, q); }
  @Get('options') options(@CurrentUser() u: AuthUser) { return this.svc.options(u); }
  @Get('viewers') viewers(@CurrentUser() u: AuthUser) { return this.svc.viewers(u); }
  @Put('viewers') setViewers(@CurrentUser() u: AuthUser, @Body() dto: ViewersDto) { return this.svc.setViewers(u, dto); }
  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CommissionDto) { return this.svc.create(u, dto); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommissionDto) { return this.svc.update(u, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(u, id); }
}

@Module({ providers: [CommissionService], controllers: [CommissionController] })
export class CommissionModule {}
