// Normaliza el WhatsApp que se captura al registrar una tienda.
//
// auth.routes.js lo requiere desde el commit c093e228, pero el archivo nunca se
// subió: cada POST /api/auth/register-tenant lanzaba MODULE_NOT_FOUND fuera del
// try y, con Express 4 sin manejador de promesas rechazadas, tiraba el proceso.
//
// Reglas (México primero, internacional con +):
//   "722 123 4567" | "7221234567"       → "+527221234567"
//   "52 722 123 4567" | "521 722…"       → "+527221234567" (el 1 móvil viejo se quita)
//   "+1 (415) 555-0100"                  → "+14155550100"
//   vacío / ausente                      → null (el campo es opcional)
//   cualquier otra cosa                  → false (inválido)

function registrationPhone(raw) {
  if (raw === undefined || raw === null) return null;
  const str = String(raw).trim();
  if (!str) return null;

  const hasPlus = str.startsWith('+');
  const digits = str.replace(/\D/g, '');
  if (!digits) return false;

  if (hasPlus) {
    if (digits.startsWith('521') && digits.length === 13) return `+52${digits.slice(3)}`;
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : false;
  }
  if (digits.length === 10) return `+52${digits}`;
  if (digits.length === 12 && digits.startsWith('52')) return `+${digits}`;
  if (digits.length === 13 && digits.startsWith('521')) return `+52${digits.slice(3)}`;
  return false;
}

module.exports = { registrationPhone };
