'use strict';

const { z } = require('zod');

// Ajustes de la caja de tienda (RestaurantConfig.retailSettings). Todo tiene
// default: un tenant sin fila, o con una clave vieja, opera igual que siempre.
const settingsSchema = z.object({
  // El cajero cuenta su efectivo sin ver cuánto debería haber.
  blindClose: z.boolean(),
  // No dejar cobrar si no hay caja abierta (si es false, la caja solo avisa).
  requireShift: z.boolean(),
  // Minutos sin tocar la pantalla antes de pedir el PIN. 0 = nunca.
  autoLockMinutes: z.number().int().min(0).max(240),
  // Tasa informativa del ticket: los precios ya incluyen IVA. 8 = frontera.
  ivaRate: z.union([z.literal(0), z.literal(8), z.literal(16)]),
  // Formas de pago visibles además de efectivo, tarjeta y transferencia.
  acceptQr: z.boolean(),
  acceptMsi: z.boolean(),
  acceptCredit: z.boolean(),
});

const DEFAULTS = {
  blindClose: false,
  requireShift: false,
  autoLockMinutes: 10,
  ivaRate: 16,
  acceptQr: true,
  acceptMsi: true,
  acceptCredit: true,
};

function readSettings(raw) {
  const out = { ...DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(DEFAULTS)) {
    const parsed = settingsSchema.shape[key].safeParse(raw[key]);
    if (parsed.success) out[key] = parsed.data;
  }
  return out;
}

module.exports = { settingsSchema, readSettings, DEFAULTS };
