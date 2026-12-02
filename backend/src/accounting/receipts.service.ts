import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../common/audit.service';
import { AuthUser } from '../common/current-user';
import { ReceiptDto, UpdateReceiptDto } from './dto';
import { documentData } from './invoices.service';
import { AccountingSettingsService } from './settings.service';
import { assertClientExists, day, nextInvoiceSequence, receiptInclude, receiptPrefix, shapeReceipt, today } from './shared';

const isUniqueClash = (e: unknown) => (e as { code?: string }).code === 'P2002';

/**
 * Purchase receipts: the invoice layout without GST, numbered in their own series (2026-27/N1).
 * They are kept apart from tax invoices, so they never change invoice totals, balances or reports.
 */
@Injectable()
export class ReceiptsService {
  constructor(private prisma: PrismaService, private audit: AuditService, private cfg: AccountingSettingsService) {}

  /** Also looks at invoices and uploaded invoices, in case an N number was used there before receipts existed. */
  async nextNumber(date = today()) {
    const prefix = receiptPrefix(await this.cfg.settings(), date);
    const [receipts, invoices, files] = await Promise.all([
      this.prisma.acctPurchaseReceipt.findMany({ where: { number: { startsWith: prefix } }, select: { number: true } }),
      this.prisma.acctInvoice.findMany({ where: { number: { startsWith: prefix } }, select: { number: true } }),
      this.prisma.acctInvoiceFile.findMany({ where: { invoiceNumber: { startsWith: prefix } }, select: { invoiceNumber: true } }),
    ]);
    return { number: nextInvoiceSequence(prefix, [...receipts.map((r) => r.number), ...invoices.map((r) => r.number), ...files.map((r) => r.invoiceNumber ?? '')]) };
  }

  async list() {
    const rows = await this.prisma.acctPurchaseReceipt.findMany({ include: receiptInclude, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 1000 });
    return rows.map(shapeReceipt);
  }

  async get(id: string) {
    const r = await this.prisma.acctPurchaseReceipt.findUnique({ where: { id }, include: receiptInclude });
    if (!r) throw new NotFoundException('Receipt not found');
    return shapeReceipt(r);
  }

  /** A receipt prints its number as "Invoice No.", so it can't share one with an invoice made in the CRM. */
  private async assertNumberFree(number: string) {
    if (await this.prisma.acctInvoice.count({ where: { number } })) throw new ConflictException(`Number ${number} is already used by an invoice`);
  }

  async create(u: AuthUser, dto: ReceiptDto) {
    await assertClientExists(this.prisma, dto.clientId);
    const number = dto.number?.trim() || (await this.nextNumber(dto.date.slice(0, 10))).number;
    await this.assertNumberFree(number);
    try {
      const data = documentData(dto);
      const r = await this.prisma.acctPurchaseReceipt.create({
        data: { ...data, number, date: day(dto.date), clientName: dto.clientName.trim(), clientDetails: data.clientDetails!, items: data.items!, createdById: u.id },
        include: receiptInclude,
      });
      const shaped = shapeReceipt(r);
      await this.audit.record({ actorId: u.id, action: 'accounting.receipt_created', entityType: 'acct_purchase_receipt', entityId: r.id, after: { number, client: r.clientName, total: shaped.total } });
      return shaped;
    } catch (e) {
      if (isUniqueClash(e)) throw new ConflictException(`Receipt number ${number} is already used`);
      throw e;
    }
  }

  async update(u: AuthUser, id: string, dto: UpdateReceiptDto) {
    const before = await this.get(id);
    await assertClientExists(this.prisma, dto.clientId);
    const number = dto.number?.trim();
    if (number && number !== before.number) await this.assertNumberFree(number);
    try {
      const r = await this.prisma.acctPurchaseReceipt.update({ where: { id }, data: { ...documentData(dto), number, cancelled: dto.cancelled }, include: receiptInclude });
      const shaped = shapeReceipt(r);
      await this.audit.record({
        actorId: u.id, action: shaped.cancelled === before.cancelled ? 'accounting.receipt_updated' : shaped.cancelled ? 'accounting.receipt_cancelled' : 'accounting.receipt_restored',
        entityType: 'acct_purchase_receipt', entityId: id, before: { number: before.number, total: before.total }, after: { number: r.number, total: shaped.total },
      });
      return shaped;
    } catch (e) {
      if (isUniqueClash(e)) throw new ConflictException(`Receipt number ${number} is already used`);
      throw e;
    }
  }

  async remove(u: AuthUser, id: string) {
    const r = await this.get(id);
    await this.prisma.acctPurchaseReceipt.delete({ where: { id } });
    await this.audit.record({ actorId: u.id, action: 'accounting.receipt_deleted', entityType: 'acct_purchase_receipt', entityId: id, before: { number: r.number, client: r.clientName, total: r.total } });
    return { deleted: true };
  }
}
