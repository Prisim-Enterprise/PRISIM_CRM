-- Purchase receipts (no GST), kept apart from tax invoices.
-- CreateTable
CREATE TABLE "acct_purchase_receipts" (
    "id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "clientId" UUID,
    "clientName" TEXT NOT NULL,
    "clientDetails" JSONB NOT NULL,
    "items" JSONB NOT NULL,
    "notes" TEXT,
    "extra" JSONB,
    "shipTo" JSONB,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "acct_purchase_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "acct_purchase_receipts_number_key" ON "acct_purchase_receipts"("number");

-- CreateIndex
CREATE INDEX "acct_purchase_receipts_date_idx" ON "acct_purchase_receipts"("date");

-- CreateIndex
CREATE INDEX "acct_purchase_receipts_clientId_idx" ON "acct_purchase_receipts"("clientId");

-- AddForeignKey
ALTER TABLE "acct_purchase_receipts" ADD CONSTRAINT "acct_purchase_receipts_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "acct_purchase_receipts" ADD CONSTRAINT "acct_purchase_receipts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- As on every table: closed to the Supabase Data API.
ALTER TABLE "acct_purchase_receipts" ENABLE ROW LEVEL SECURITY;
