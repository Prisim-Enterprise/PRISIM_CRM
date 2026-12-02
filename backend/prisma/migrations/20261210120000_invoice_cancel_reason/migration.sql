-- Why and when an invoice was cancelled. Both stay empty on invoices cancelled before this.
-- AlterTable
ALTER TABLE "acct_invoices" ADD COLUMN     "cancelReason" TEXT,
ADD COLUMN     "cancelledAt" TIMESTAMP(3);

