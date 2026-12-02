-- Sales commission: what each salesperson earned per client or deal, and who may open the Commission tab.
-- CreateEnum
CREATE TYPE "CommissionSource" AS ENUM ('META_ADS', 'GOOGLE_ADS', 'DIRECT');

-- CreateEnum
CREATE TYPE "CommissionKind" AS ENUM ('CLIENT', 'DEAL', 'MONTHLY');

-- CreateEnum
CREATE TYPE "CommissionStatus" AS ENUM ('PENDING', 'PAID');

-- CreateTable
CREATE TABLE "commissions" (
    "id" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "salespersonId" UUID NOT NULL,
    "leadId" UUID,
    "source" "CommissionSource" NOT NULL,
    "kind" "CommissionKind" NOT NULL,
    "period" TEXT,
    "dealDate" DATE NOT NULL,
    "dealValue" DECIMAL(14,2) NOT NULL,
    "rate" DECIMAL(5,2) NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "status" "CommissionStatus" NOT NULL DEFAULT 'PENDING',
    "paidOn" DATE,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_viewers" (
    "userId" UUID NOT NULL,
    "addedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_viewers_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "commissions_salespersonId_dealDate_idx" ON "commissions"("salespersonId", "dealDate");

-- CreateIndex
CREATE INDEX "commissions_clientId_idx" ON "commissions"("clientId");

-- CreateIndex
CREATE INDEX "commissions_dealDate_idx" ON "commissions"("dealDate");

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_salespersonId_fkey" FOREIGN KEY ("salespersonId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commissions" ADD CONSTRAINT "commissions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_viewers" ADD CONSTRAINT "commission_viewers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_viewers" ADD CONSTRAINT "commission_viewers_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- As on every table: closed to the Supabase Data API.
ALTER TABLE "commissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "commission_viewers" ENABLE ROW LEVEL SECURITY;
