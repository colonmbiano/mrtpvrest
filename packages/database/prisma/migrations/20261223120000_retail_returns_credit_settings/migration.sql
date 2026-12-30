-- Tienda (MRTPV Retail): devoluciones parciales, clientes con crédito, datos
-- para reimprimir y facturar, y ajustes de la caja.
--
-- Compatible hacia atrás: solo columnas nullable o con default y tablas nuevas.
-- El backend anterior las ignora mientras conviven durante el despliegue.


-- AlterEnum
ALTER TYPE "RetailPaymentMethod" ADD VALUE 'CREDIT';

-- AlterTable
ALTER TABLE "restaurant_config" ADD COLUMN     "retailSettings" JSONB;

-- AlterTable
ALTER TABLE "retail_sales" ADD COLUMN     "cashChange" DECIMAL(12,2),
ADD COLUMN     "cashReceived" DECIMAL(12,2),
ADD COLUMN     "createdByName" TEXT,
ADD COLUMN     "customerId" TEXT,
ADD COLUMN     "invoiceData" JSONB,
ADD COLUMN     "invoiceStatus" TEXT,
ADD COLUMN     "invoiceUuid" TEXT,
ADD COLUMN     "returnedTotal" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "retail_sale_lines" ADD COLUMN     "returnedQty" DECIMAL(12,3) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "retail_payments" ADD COLUMN     "shiftId" TEXT;

-- AlterTable
ALTER TABLE "retail_cash_shifts" ADD COLUMN     "totalCashRefunds" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "totalCreditPaid" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "totalCreditPaidCash" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "totalCreditSales" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "retail_sale_returns" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "shiftId" TEXT,
    "clientReturnId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'RETURN',
    "total" DECIMAL(12,2) NOT NULL,
    "lines" JSONB NOT NULL,
    "refunds" JSONB NOT NULL,
    "restocked" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "retail_sale_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retail_customers" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "rfc" TEXT,
    "legalName" TEXT,
    "taxRegime" TEXT,
    "postalCode" TEXT,
    "cfdiUse" TEXT,
    "priceListId" TEXT,
    "creditLimit" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "retail_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retail_credit_entries" (
    "id" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "locationId" TEXT,
    "saleId" TEXT,
    "shiftId" TEXT,
    "type" TEXT NOT NULL,
    "method" "RetailPaymentMethod",
    "amount" DECIMAL(12,2) NOT NULL,
    "balanceAfter" DECIMAL(12,2) NOT NULL,
    "clientEntryId" TEXT,
    "reference" TEXT,
    "notes" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "retail_credit_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "retail_sale_returns_saleId_idx" ON "retail_sale_returns"("saleId");

-- CreateIndex
CREATE INDEX "retail_sale_returns_shiftId_idx" ON "retail_sale_returns"("shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "retail_sale_returns_restaurantId_clientReturnId_key" ON "retail_sale_returns"("restaurantId", "clientReturnId");

-- CreateIndex
CREATE INDEX "retail_customers_restaurantId_name_idx" ON "retail_customers"("restaurantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "retail_customers_restaurantId_phone_key" ON "retail_customers"("restaurantId", "phone");

-- CreateIndex
CREATE INDEX "retail_credit_entries_customerId_createdAt_idx" ON "retail_credit_entries"("customerId", "createdAt");

-- CreateIndex
CREATE INDEX "retail_credit_entries_shiftId_idx" ON "retail_credit_entries"("shiftId");

-- CreateIndex
CREATE UNIQUE INDEX "retail_credit_entries_restaurantId_clientEntryId_key" ON "retail_credit_entries"("restaurantId", "clientEntryId");

-- CreateIndex
CREATE INDEX "retail_sales_customerId_idx" ON "retail_sales"("customerId");

-- CreateIndex
CREATE INDEX "retail_payments_shiftId_idx" ON "retail_payments"("shiftId");

-- AddForeignKey
ALTER TABLE "retail_sales" ADD CONSTRAINT "retail_sales_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "retail_customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_payments" ADD CONSTRAINT "retail_payments_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "retail_cash_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_sale_returns" ADD CONSTRAINT "retail_sale_returns_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_sale_returns" ADD CONSTRAINT "retail_sale_returns_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "retail_sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_sale_returns" ADD CONSTRAINT "retail_sale_returns_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "retail_cash_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_customers" ADD CONSTRAINT "retail_customers_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_credit_entries" ADD CONSTRAINT "retail_credit_entries_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_credit_entries" ADD CONSTRAINT "retail_credit_entries_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "retail_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_credit_entries" ADD CONSTRAINT "retail_credit_entries_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "retail_sales"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retail_credit_entries" ADD CONSTRAINT "retail_credit_entries_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "retail_cash_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Acceso solo desde el backend: RLS activo sin políticas = nadie entra por la
-- API pública de Supabase (mismo criterio que el resto de las tablas retail_*).
ALTER TABLE "retail_sale_returns"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "retail_customers"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "retail_credit_entries" ENABLE ROW LEVEL SECURITY;

-- Integridad que Prisma no expresa.
ALTER TABLE "retail_sale_lines" ADD CONSTRAINT "retail_sale_lines_returned_check"
  CHECK ("returnedQty" >= 0 AND "returnedQty" <= "quantity");
ALTER TABLE "retail_credit_entries" ADD CONSTRAINT "retail_credit_entries_amount_check"
  CHECK ("amount" > 0);
