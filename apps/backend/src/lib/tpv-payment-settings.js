'use strict';

// Ajustes de cobro de una sucursal: qué métodos ofrece la caja, qué propinas
// sugiere y si imprime el ticket al cobrar. Viven en TpvRemoteConfig.extra junto
// a otros ajustes, así que siempre se mezclan: nunca se reemplaza el objeto.

const TENDERS = ['CASH', 'CARD', 'TRANSFER'];
const METHODS = [...TENDERS, 'COURTESY'];

/** Valida el cuerpo del PUT. Devuelve { data } o { error } con texto para el usuario. */
function parsePaymentSettings(body) {
  const { methods, tipSuggestions, printReceipt } = body || {};
  if (!Array.isArray(methods) || methods.some((m) => !METHODS.includes(m))) {
    return { error: 'Método de pago no reconocido' };
  }
  if (!methods.some((m) => TENDERS.includes(m))) {
    return { error: 'Deja activo al menos efectivo, tarjeta o transferencia' };
  }
  const tips = Array.isArray(tipSuggestions) ? tipSuggestions.map(Number) : [];
  if (tips.length < 1 || tips.length > 4 || tips.some((n) => !Number.isFinite(n) || n <= 0 || n > 50)) {
    return { error: 'Las propinas deben ser de 1 a 50 %' };
  }
  return {
    data: {
      paymentMethods: METHODS.filter((m) => methods.includes(m)),
      tipSuggestions: [...new Set(tips)].sort((a, b) => a - b),
      printReceipt: printReceipt === true,
    },
  };
}

module.exports = { parsePaymentSettings };
