import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Injectable, Logger, Module, NotFoundException,
  Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FileUpload } from '../common/file-upload';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateIf,
} from 'class-validator';
import { Prisma, TaskPriority, TaskStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../common/access.service';
import { AuditService } from '../common/audit.service';
import { AuthUser, CurrentUser } from '../common/current-user';
import { NotificationsService } from '../notifications/notifications';
import { MAX_UPLOAD_BYTES, StorageService } from '../common/storage.service';
import { localDayRange, addDays, localWallTimeToUtc } from '../common/time';

const toArray = ({ value }: { value: unknown }) =>
  value === undefined || value === '' ? undefined : Array.isArray(value) ? value : String(value).split(',');

export class TaskQuery {
  @IsOptional() @IsString() assignee?: string; // "me" | "unassigned" | id
  @IsOptional() @IsUUID() teamId?: string;
  @IsOptional() @IsUUID() leadId?: string;
  @IsOptional() @IsUUID() clientId?: string;
  @IsOptional() @Transform(toArray) @IsEnum(TaskStatus, { each: true }) status?: TaskStatus[];
  @IsOptional() @Transform(toArray) @IsEnum(TaskPriority, { each: true }) priority?: TaskPriority[];
  @IsOptional() @IsIn(['overdue', 'today', 'week']) due?: string;
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(['true', 'false']) createdByMe?: string;
  /** YYYY-MM: Done shows only tasks finished that month. Unfinished tasks always show, whatever the month. */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'doneMonth must be YYYY-MM' }) doneMonth?: string;
}

class CreateTaskDto {
  @IsString() @MinLength(2) @MaxLength(200) title: string;
  @IsOptional() @IsString() @MaxLength(10000) description?: string;
  /** Older single-assignee form; assigneeIds takes priority. */
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true }) assigneeIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) clientIds?: string[];
  @IsOptional() @IsUUID() teamId?: string;
  @IsOptional() @IsUUID() leadId?: string;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsEnum(TaskPriority) priority?: TaskPriority;
  @IsOptional() @IsDateString() startAt?: string;
  @IsOptional() @IsDateString() dueAt?: string;
  @IsOptional() @IsBoolean() requiresReview?: boolean;
}

class UpdateTaskDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(200) title?: string;
  @IsOptional() @IsString() @MaxLength(10000) description?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() assigneeId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true }) assigneeIds?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsUUID('all', { each: true }) clientIds?: string[];
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() teamId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() leadId?: string | null;
  @IsOptional() @IsEnum(TaskPriority) priority?: TaskPriority;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() startAt?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsDateString() dueAt?: string | null;
  @IsOptional() @IsBoolean() requiresReview?: boolean;
}

class MoveDto {
  @IsEnum(TaskStatus) status: TaskStatus;
  @IsOptional() @IsNumber() position?: number;
}

class ReviewDto {
  @IsIn(['approve', 'reject']) decision: 'approve' | 'reject';
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

class CommentDto {
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
}

class ChecklistDto {
  @IsString() @MinLength(1) @MaxLength(500) text: string;
}

class ChecklistUpdateDto {
  @IsOptional() @IsString() @MaxLength(500) text?: string;
  @IsOptional() @IsBoolean() done?: boolean;
}

const person = { select: { id: true, fullName: true } } as const;
const assigneesInclude = { include: { user: person }, orderBy: { createdAt: 'asc' } } as const;
const clientsInclude = { include: { client: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } } as const;
const listInclude = {
  assignee: person,
  assignees: assigneesInclude,
  clients: clientsInclude,
  createdBy: person,
  team: { select: { id: true, name: true } },
  lead: { select: { id: true, fullName: true } },
  _count: { select: { comments: true, subtasks: true, attachments: true, checklist: true } },
  checklist: { select: { done: true } },
} satisfies Prisma.TaskInclude;

const TERMINAL: TaskStatus[] = ['DONE'];
/**
 * Done starts empty each month: finished tasks show in the month they were finished (business timezone).
 * Tasks not yet done are never filtered out, so they carry on into the next month until they are finished.
 * Tasks finished before completedAt was recorded fall back to when they were last changed.
 */
export function doneMonthWhere(month: string): Prisma.TaskWhereInput {
  const [y, m] = month.split('-').map(Number);
  const range = { gte: localWallTimeToUtc(y, m, 1), lt: localWallTimeToUtc(y, m + 1, 1) };
  return { OR: [{ status: { not: 'DONE' } }, { status: 'DONE', OR: [{ completedAt: range }, { completedAt: null, updatedAt: range }] }] };
}
/** Everyone on a task: the assignees list, or the single assignee for rows written before it existed. */
const peopleOn = (t: { assigneeId: string | null; assignees?: { userId: string }[] }) =>
  t.assignees?.length ? t.assignees.map((a) => a.userId) : t.assigneeId ? [t.assigneeId] : [];
const onTask = (userId: string): Prisma.TaskWhereInput => ({ OR: [{ assigneeId: userId }, { assignees: { some: { userId } } }] });

@Injectable()
export class TasksService {
  constructor(
    private prisma: PrismaService,
    private access: AccessService,
    private audit: AuditService,
    private notifications: NotificationsService,
    private storage: StorageService,
  ) {}

  /** Tasks are private: you see the ones you are assigned to or created. Admins (tasks.view.all) see all. */
  private async visibleWhere(user: AuthUser): Promise<Prisma.TaskWhereInput> {
    if (user.permissions.has('tasks.view.all')) return {};
    return { OR: [onTask(user.id), { createdById: user.id }] };
  }

  private async canManage(user: AuthUser, task: { createdById: string; assigneeId: string | null; teamId: string | null; assignees?: { userId: string }[] }) {
    // The creator, or someone who can manage every task (Admin, Super Admin).
    return task.createdById === user.id || user.permissions.has('tasks.manage.all');
  }

  private async load(user: AuthUser, id: string) {
    const task = await this.prisma.task.findUnique({ where: { id }, include: { assignees: { select: { userId: true }, orderBy: { createdAt: 'asc' } } } });
    if (!task) throw new NotFoundException('Task not found');
    const visible = await this.prisma.task.count({ where: { AND: [{ id }, await this.visibleWhere(user)] } });
    if (!visible) throw new NotFoundException('Task not found');
    const canManage = await this.canManage(user, task);
    const people = peopleOn(task);
    const canWork = canManage || people.includes(user.id);
    return { task, people, canManage, canWork };
  }

  private activity(tx: Prisma.TransactionClient | PrismaService, taskId: string, actorId: string, action: string, detail?: object) {
    return tx.taskActivity.create({ data: { taskId, actorId, action, detail: detail as Prisma.InputJsonValue } });
  }

  private async assertCanAssignTo(user: AuthUser, assigneeIds: string[]) {
    const others = assigneeIds.filter((id) => id !== user.id);
    if (!others.length) return;
    const anyone = user.permissions.has('tasks.assign.anyone') || user.permissions.has('tasks.manage.all');
    if (!anyone && !user.permissions.has('tasks.create_for_others')) throw new ForbiddenException('You can only create tasks for yourself');
    const found = await this.prisma.user.count({ where: { id: { in: others }, isActive: true, deletedAt: null } });
    if (found !== others.length) throw new BadRequestException('One or more people are inactive or do not exist');
    if (anyone) return;
    const team = await this.access.teamMemberIds(user);
    if (others.every((id) => team.includes(id))) return;
    throw new ForbiddenException('You can only assign tasks to members of your team');
  }

  /** Checks the clients exist; returns them without duplicates. */
  private async validClients(ids?: string[]) {
    const unique = [...new Set(ids ?? [])];
    if (unique.length && (await this.prisma.client.count({ where: { id: { in: unique } } })) !== unique.length) {
      throw new BadRequestException('One or more clients do not exist');
    }
    return unique;
  }

  /** The new assignee list from a request: assigneeIds, or the older single assigneeId. Undefined means unchanged. */
  private wanted(dto: { assigneeId?: string | null; assigneeIds?: string[] }) {
    if (dto.assigneeIds !== undefined) return [...new Set(dto.assigneeIds)];
    if (dto.assigneeId !== undefined) return dto.assigneeId ? [dto.assigneeId] : [];
    return undefined;
  }

  async list(user: AuthUser, q: TaskQuery) {
    const and: Prisma.TaskWhereInput[] = [await this.visibleWhere(user), { parentId: null }];
    if (q.assignee === 'me') and.push(onTask(user.id));
    else if (q.assignee === 'unassigned') and.push({ assigneeId: null, assignees: { none: {} } });
    else if (q.assignee) and.push(onTask(q.assignee));
    if (q.createdByMe === 'true') and.push({ createdById: user.id });
    if (q.teamId) and.push({ teamId: q.teamId });
    if (q.leadId) and.push({ leadId: q.leadId });
    if (q.clientId) and.push({ clients: { some: { clientId: q.clientId } } });
    if (q.status?.length) and.push({ status: { in: q.status } });
    if (q.priority?.length) and.push({ priority: { in: q.priority } });
    if (q.doneMonth) and.push(doneMonthWhere(q.doneMonth));
    if (q.search) {
      const n = Number(q.search.replace(/^PRS-/i, ''));
      and.push({ OR: [{ title: { contains: q.search, mode: 'insensitive' } }, ...(Number.isInteger(n) && n > 0 ? [{ number: n }] : [])] });
    }
    const now = new Date();
    if (q.due === 'overdue') and.push({ dueAt: { lt: now }, status: { notIn: TERMINAL } });
    if (q.due === 'today') { const r = localDayRange(now); and.push({ dueAt: { gte: r.start, lt: r.end } }); }
    if (q.due === 'week') and.push({ dueAt: { gte: localDayRange(now).start, lt: addDays(localDayRange(now).start, 7) } });
    const tasks = await this.prisma.task.findMany({
      where: { AND: and }, include: listInclude, orderBy: [{ position: 'asc' }, { createdAt: 'desc' }], take: 1000,
    });
    return tasks.map(({ checklist, ...t }) => ({
      ...t,
      key: `PRS-${t.number}`,
      isOverdue: !!t.dueAt && t.dueAt < now && !TERMINAL.includes(t.status),
      checklistDone: checklist.filter((c) => c.done).length,
    }));
  }

  async get(user: AuthUser, id: string) {
    const { canManage, canWork } = await this.load(user, id);
    const task = await this.prisma.task.findUniqueOrThrow({
      where: { id },
      include: {
        assignee: person, assignees: assigneesInclude, clients: clientsInclude, createdBy: person, team: { select: { id: true, name: true } },
        lead: { select: { id: true, fullName: true, phoneE164: true } },
        parent: { select: { id: true, number: true, title: true } },
        subtasks: { include: { assignee: person, assignees: assigneesInclude }, orderBy: { createdAt: 'asc' } },
        checklist: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] },
        comments: { include: { author: person }, orderBy: { createdAt: 'asc' } },
        attachments: { include: { uploadedBy: person }, orderBy: { createdAt: 'desc' } },
        activities: { include: { actor: person }, orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    return {
      ...task,
      key: `PRS-${task.number}`,
      subtasks: task.subtasks.map((s) => ({ ...s, key: `PRS-${s.number}` })),
      isOverdue: !!task.dueAt && task.dueAt < new Date() && !TERMINAL.includes(task.status),
      permissions: { canManage, canWork },
    };
  }

  async create(user: AuthUser, dto: CreateTaskDto) {
    // No one chosen: a team task stays unassigned, anything else is the creator's own.
    const people = this.wanted(dto) ?? (dto.teamId ? [] : [user.id]);
    await this.assertCanAssignTo(user, people);
    if (dto.parentId) {
      const { canWork } = await this.load(user, dto.parentId);
      if (!canWork) throw new ForbiddenException('You cannot add subtasks here');
    }
    if (dto.leadId) await this.prisma.lead.findUniqueOrThrow({ where: { id: dto.leadId } });
    const clientIds = await this.validClients(dto.clientIds);
    const max = await this.prisma.task.aggregate({ _max: { position: true }, where: { status: 'TODO' } });
    const task = await this.prisma.$transaction(async (tx) => {
      const t = await tx.task.create({
        data: {
          title: dto.title.trim(), description: dto.description, createdById: user.id, assigneeId: people[0] ?? null,
          assignees: { create: people.map((userId, i) => ({ userId, createdAt: new Date(Date.now() + i) })) },
          clients: { create: clientIds.map((clientId, i) => ({ clientId, createdAt: new Date(Date.now() + i) })) },
          teamId: dto.teamId, leadId: dto.leadId, parentId: dto.parentId, priority: dto.priority ?? 'MEDIUM',
          startAt: dto.startAt ? new Date(dto.startAt) : null, dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
          requiresReview: dto.requiresReview ?? false, position: (max._max.position ?? 0) + 1000,
        },
      });
      await this.activity(tx, t.id, user.id, 'created');
      return t;
    });
    const others = people.length - 1;
    await this.notifications.notifyMany(people.filter((id) => id !== user.id), {
      type: 'task.assigned', title: `New task: PRS-${task.number} ${task.title}`,
      body: `${task.priority} priority, from ${user.fullName}${others > 0 ? ` · shared with ${others} other${others > 1 ? 's' : ''}` : ''}`,
      link: `/tasks?open=${task.id}`,
    });
    return task;
  }

  /**
   * A To-do task for one person, made by another feature (Media's editor and poster).
   * That feature has already checked the actor may assign the work, so no task permissions are needed.
   */
  async createLinked(actor: AuthUser, userId: string, data: { title: string; description?: string; dueAt?: Date | null; clientIds?: string[] }) {
    const max = await this.prisma.task.aggregate({ _max: { position: true }, where: { status: 'TODO' } });
    const task = await this.prisma.$transaction(async (tx) => {
      const t = await tx.task.create({
        data: {
          title: data.title.slice(0, 200), description: data.description, createdById: actor.id, assigneeId: userId,
          assignees: { create: [{ userId }] },
          clients: { create: [...new Set(data.clientIds ?? [])].map((clientId, i) => ({ clientId, createdAt: new Date(Date.now() + i) })) },
          dueAt: data.dueAt ?? null, position: (max._max.position ?? 0) + 1000,
        },
      });
      await this.activity(tx, t.id, actor.id, 'created');
      return t;
    });
    if (userId !== actor.id) {
      await this.notifications.notify(userId, {
        type: 'task.assigned', title: `New task: PRS-${task.number} ${task.title}`, body: `From ${actor.fullName}`, link: `/tasks?open=${task.id}`,
      });
    }
    return task;
  }

  /** Hands a linked task to someone else, keeping its history. */
  async reassignLinked(actor: AuthUser, taskId: string, userId: string) {
    const task = await this.prisma.$transaction(async (tx) => {
      await tx.taskAssignee.deleteMany({ where: { taskId } });
      const t = await tx.task.update({ where: { id: taskId }, data: { assigneeId: userId, assignees: { create: [{ userId }] } } });
      await this.activity(tx, taskId, actor.id, 'assigned', { to: [userId] });
      return t;
    });
    if (userId !== actor.id) {
      await this.notifications.notify(userId, {
        type: 'task.assigned', title: `Task assigned to you: PRS-${task.number} ${task.title}`, body: `By ${actor.fullName}`, link: `/tasks?open=${task.id}`,
      });
    }
    return task;
  }

  async update(user: AuthUser, id: string, dto: UpdateTaskDto) {
    const { task, people: before, canManage, canWork } = await this.load(user, id);
    const managerFields: (keyof UpdateTaskDto)[] = ['assigneeId', 'assigneeIds', 'clientIds', 'teamId', 'priority', 'dueAt', 'startAt', 'requiresReview', 'title'];
    if (!canWork) throw new ForbiddenException('You cannot edit this task');
    if (!canManage && managerFields.some((f) => dto[f] !== undefined)) {
      throw new ForbiddenException('Only the task creator or a manager can change these fields');
    }
    const people = this.wanted(dto);
    const peopleChanged = !!people && (people.length !== before.length || people.some((p, i) => p !== before[i]));
    const added = people ? people.filter((p) => !before.includes(p)) : [];
    if (peopleChanged) await this.assertCanAssignTo(user, added);
    const data: Prisma.TaskUncheckedUpdateInput = {};
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    const set = <K extends keyof Prisma.TaskUncheckedUpdateInput>(k: K, v: Prisma.TaskUncheckedUpdateInput[K], from: unknown) => {
      data[k] = v;
      changes[k as string] = { from, to: v };
    };
    if (dto.title !== undefined) set('title', dto.title.trim(), task.title);
    if (dto.description !== undefined) data.description = dto.description;
    if (people && peopleChanged) { data.assigneeId = people[0] ?? null; changes.assignees = { from: before, to: people }; }
    const clientIds = dto.clientIds !== undefined ? await this.validClients(dto.clientIds) : undefined;
    const oldClients = clientIds ? (await this.prisma.taskClient.findMany({ where: { taskId: id }, select: { clientId: true } })).map((c) => c.clientId) : [];
    const clientsChanged = !!clientIds && (clientIds.length !== oldClients.length || clientIds.some((c) => !oldClients.includes(c)));
    if (clientsChanged) changes.clients = { from: oldClients, to: clientIds };
    if (dto.teamId !== undefined) set('teamId', dto.teamId, task.teamId);
    if (dto.leadId !== undefined) set('leadId', dto.leadId, task.leadId);
    if (dto.priority !== undefined) set('priority', dto.priority, task.priority);
    if (dto.startAt !== undefined) set('startAt', dto.startAt ? new Date(dto.startAt) : null, task.startAt);
    if (dto.dueAt !== undefined) { set('dueAt', dto.dueAt ? new Date(dto.dueAt) : null, task.dueAt); data.overdueNotified = false; }
    if (dto.requiresReview !== undefined) set('requiresReview', dto.requiresReview, task.requiresReview);
    const updated = await this.prisma.$transaction(async (tx) => {
      if (people && peopleChanged) {
        await tx.taskAssignee.deleteMany({ where: { taskId: id, userId: { notIn: people } } });
        // Kept in the chosen order, so the first person stays first.
        for (const [i, userId] of people.entries()) {
          const createdAt = new Date(Date.now() + i);
          await tx.taskAssignee.upsert({ where: { taskId_userId: { taskId: id, userId } }, update: { createdAt }, create: { taskId: id, userId, createdAt } });
        }
      }
      if (clientIds && clientsChanged) {
        await tx.taskClient.deleteMany({ where: { taskId: id, clientId: { notIn: clientIds } } });
        await tx.taskClient.createMany({ data: clientIds.map((clientId) => ({ taskId: id, clientId })), skipDuplicates: true });
      }
      const t = await tx.task.update({ where: { id }, data });
      if (Object.keys(changes).length) await this.activity(tx, id, user.id, 'updated', changes);
      else if (dto.description !== undefined) await this.activity(tx, id, user.id, 'description_updated');
      return t;
    });
    await this.notifications.notifyMany(added.filter((p) => p !== user.id), {
      type: 'task.assigned', title: `Task assigned to you: PRS-${task.number} ${updated.title}`, body: `By ${user.fullName}`, link: `/tasks?open=${id}`,
    });
    return updated;
  }

  async move(user: AuthUser, id: string, dto: MoveDto) {
    const { task, people, canManage, canWork } = await this.load(user, id);
    if (!canWork) throw new ForbiddenException('You cannot move this task');
    // Tasks that need review go through REVIEW; only a manager can approve them to DONE.
    if (dto.status === 'DONE' && task.requiresReview && task.status !== 'DONE' && !(canManage && !people.includes(user.id))) {
      throw new BadRequestException('This task needs manager review. Move it to Review instead.');
    }
    const statusChanged = dto.status !== task.status;
    await this.prisma.$transaction(async (tx) => {
      await tx.task.update({
        where: { id },
        data: {
          status: dto.status,
          position: dto.position ?? task.position,
          completedAt: dto.status === 'DONE' ? task.completedAt ?? new Date() : null,
        },
      });
      if (statusChanged) await this.activity(tx, id, user.id, 'status_changed', { from: task.status, to: dto.status });
    });
    if (statusChanged && dto.status === 'REVIEW' && task.createdById !== user.id) {
      await this.notifications.notify(task.createdById, {
        type: 'task.review', title: `Ready for review: PRS-${task.number} ${task.title}`, body: `From ${user.fullName}`, link: `/tasks?open=${id}`,
      });
    }
    if (statusChanged && dto.status === 'BLOCKED' && task.createdById !== user.id) {
      await this.notifications.notify(task.createdById, {
        type: 'task.blocked', title: `Blocked: PRS-${task.number} ${task.title}`, body: `Marked by ${user.fullName}`, link: `/tasks?open=${id}`,
      });
    }
    return { ok: true };
  }

  async review(user: AuthUser, id: string, dto: ReviewDto) {
    const { task, people, canManage } = await this.load(user, id);
    if (!canManage) throw new ForbiddenException('Only the task creator or a manager can review');
    if (task.status !== 'REVIEW') throw new BadRequestException('Task is not waiting for review');
    if (dto.decision === 'reject' && !dto.note?.trim()) throw new BadRequestException('Add a note explaining what needs to change');
    const to: TaskStatus = dto.decision === 'approve' ? 'DONE' : 'IN_PROGRESS';
    await this.prisma.$transaction(async (tx) => {
      await tx.task.update({ where: { id }, data: { status: to, reviewNote: dto.note, completedAt: to === 'DONE' ? new Date() : null } });
      await this.activity(tx, id, user.id, dto.decision === 'approve' ? 'review_approved' : 'review_rejected', { note: dto.note });
      if (dto.note?.trim()) await tx.taskComment.create({ data: { taskId: id, authorId: user.id, body: `Review ${dto.decision === 'approve' ? 'approved' : 'changes requested'}: ${dto.note.trim()}` } });
    });
    await this.notifications.notifyMany(people.filter((p) => p !== user.id), {
      type: 'task.reviewed',
      title: `${dto.decision === 'approve' ? 'Approved' : 'Changes requested'}: PRS-${task.number} ${task.title}`,
      body: dto.note, link: `/tasks?open=${id}`,
    });
    return { ok: true };
  }

  async remove(user: AuthUser, id: string) {
    const { task, canManage } = await this.load(user, id);
    if (!canManage) throw new ForbiddenException('Only the task creator or a manager can delete this task');
    const files = await this.prisma.attachment.findMany({ where: { task: { OR: [{ id }, { parentId: id }] } } });
    await this.prisma.task.delete({ where: { id } });
    for (const f of files) await this.storage.remove(f.storageKey);
    await this.audit.record({ actorId: user.id, action: 'task.deleted', entityType: 'task', entityId: id, before: { number: task.number, title: task.title } });
    return { ok: true };
  }

  async comment(user: AuthUser, id: string, body: string) {
    const { task, people } = await this.load(user, id);
    const c = await this.prisma.taskComment.create({ data: { taskId: id, authorId: user.id, body: body.trim() }, include: { author: person } });
    const notify = [...new Set([...people, task.createdById])].filter((u) => u !== user.id);
    await this.notifications.notifyMany(notify, {
      type: 'task.comment', title: `${user.fullName} commented on PRS-${task.number}`, body: body.slice(0, 140), link: `/tasks?open=${id}`,
    });
    return c;
  }

  async addChecklist(user: AuthUser, id: string, text: string) {
    const { canWork } = await this.load(user, id);
    if (!canWork) throw new ForbiddenException();
    const count = await this.prisma.taskChecklistItem.count({ where: { taskId: id } });
    return this.prisma.taskChecklistItem.create({ data: { taskId: id, text: text.trim(), position: count } });
  }

  async updateChecklist(user: AuthUser, id: string, itemId: string, dto: ChecklistUpdateDto) {
    const { canWork } = await this.load(user, id);
    if (!canWork) throw new ForbiddenException();
    const item = await this.prisma.taskChecklistItem.findFirst({ where: { id: itemId, taskId: id } });
    if (!item) throw new NotFoundException('Checklist item not found');
    return this.prisma.taskChecklistItem.update({ where: { id: itemId }, data: { text: dto.text, done: dto.done } });
  }

  async removeChecklist(user: AuthUser, id: string, itemId: string) {
    const { canWork } = await this.load(user, id);
    if (!canWork) throw new ForbiddenException();
    await this.prisma.taskChecklistItem.deleteMany({ where: { id: itemId, taskId: id } });
    return { ok: true };
  }

  async attach(user: AuthUser, id: string, file: Express.Multer.File) {
    const { canWork } = await this.load(user, id);
    if (!canWork) throw new ForbiddenException();
    this.storage.validate(file);
    const key = await this.storage.save('attachment', file.buffer, file.originalname, file.mimetype);
    const a = await this.prisma.attachment.create({
      data: { storageKey: key, fileName: file.originalname.slice(0, 200), mimeType: file.mimetype, sizeBytes: file.size, uploadedById: user.id, taskId: id },
    });
    await this.activity(this.prisma, id, user.id, 'attachment_added', { fileName: a.fileName });
    return a;
  }

  /** Used by the attachments controller to authorise downloads. */
  async assertCanView(user: AuthUser, taskId: string) {
    await this.load(user, taskId);
  }

  async assertCanWork(user: AuthUser, taskId: string) {
    const { canWork } = await this.load(user, taskId);
    if (!canWork) throw new ForbiddenException();
  }
}

@Injectable()
export class TaskReminders {
  private log = new Logger('TaskReminders');
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async overdue() {
    try {
      const tasks = await this.prisma.task.findMany({
        where: { dueAt: { lt: new Date() }, status: { notIn: TERMINAL }, overdueNotified: false, OR: [{ assigneeId: { not: null } }, { assignees: { some: {} } }] },
        include: { assignees: { select: { userId: true } } },
        take: 500,
      });
      for (const t of tasks) {
        if ((await this.prisma.task.updateMany({ where: { id: t.id, overdueNotified: false }, data: { overdueNotified: true } })).count !== 1) continue;
        await this.notifications.notifyMany(peopleOn(t), { type: 'task.overdue', title: `Overdue task: PRS-${t.number} ${t.title}`, link: `/tasks?open=${t.id}` });
        // Whoever handed the task out hears about it too (unless they are on it themselves).
        if (t.createdById && !peopleOn(t).includes(t.createdById)) {
          await this.notifications.notify(t.createdById, { type: 'task.overdue', title: `Not done yet: PRS-${t.number} ${t.title}`, body: 'A task you assigned is past its due date.', link: `/tasks?open=${t.id}` });
        }
      }
    } catch (e) {
      this.log.error(`Overdue check failed: ${(e as Error).message}`);
    }
  }
}

@ApiTags('Tasks')
@ApiBearerAuth()
@Controller('tasks')
export class TasksController {
  constructor(private tasks: TasksService) {}

  @Get() list(@CurrentUser() u: AuthUser, @Query() q: TaskQuery) { return this.tasks.list(u, q); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.tasks.get(u, id); }
  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateTaskDto) { return this.tasks.create(u, dto); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTaskDto) { return this.tasks.update(u, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.tasks.remove(u, id); }
  @Post(':id/move') move(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveDto) { return this.tasks.move(u, id, dto); }
  @Post(':id/review') review(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewDto) { return this.tasks.review(u, id, dto); }
  @Post(':id/comments') comment(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CommentDto) { return this.tasks.comment(u, id, dto.body); }
  @Post(':id/checklist') addItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ChecklistDto) { return this.tasks.addChecklist(u, id, dto.text); }
  @Patch(':id/checklist/:itemId') updItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string, @Body() dto: ChecklistUpdateDto) { return this.tasks.updateChecklist(u, id, itemId, dto); }
  @Delete(':id/checklist/:itemId') delItem(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('itemId', ParseUUIDPipe) itemId: string) { return this.tasks.removeChecklist(u, id, itemId); }

  @Post(':id/attachments')
  @FileUpload()
  attach(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File) {
    return this.tasks.attach(u, id, file);
  }
}

@Module({ providers: [TasksService, TaskReminders], controllers: [TasksController], exports: [TasksService, TaskReminders] })
export class TasksModule {}
