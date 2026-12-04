-- Granularidad de impresión de la comanda en cocina.
--   "consolidated" (default) → una comanda con todos los productos (histórico).
--   "per_item"              → una comanda independiente por producto.
-- Compatible hacia atrás: columna nullable-equivalente (NOT NULL con default),
-- la versión previa del backend simplemente la ignora.
ALTER TABLE "TicketConfig" ADD COLUMN "kitchenPrintMode" TEXT NOT NULL DEFAULT 'consolidated';
