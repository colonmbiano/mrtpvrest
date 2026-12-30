# Checkout directo de tarjeta (piloto, deshabilitado por defecto)

El comprador inicia una orden ONLINE con `checkoutMode: CARD_BRICK` únicamente si la ficha del comercio publica ese método. La API genera una configuración pública de Mercado Pago Card Payment Brick con el importe cotizado, no una preferencia alojada. El servidor rechaza la creación de preferencias para esa orden. El token de tarjeta se obtiene del SDK oficial; la API no acepta campos de tarjeta completos ni montos introducidos por el cliente. La orden se confirma por el webhook existente, tras cotejar la identidad del cobrador, importe, comisión y referencia de orden.

## Activación
- `MARKETPLACE_CARD_BRICKS_ENABLED=true`
- `MARKETPLACE_CARD_BRICKS_MERCHANTS=<ids de comercios autorizados separados por comas>`
- `MARKETPLACE_COMMISSION_BPS=0` debe estar configurada de antemano: este piloto NO implementa reparto de fondos (no alterar la comisión de otros comercios). El publicKey se lee de la misma integración habilitada del comercio, junto a su token privado exclusivamente en servidor.
- El pago v1, la red de pagos y webhook firmado deben estar ya configurados. No colocar tokens privados en el frontend.
- Validar en entorno de pruebas con credenciales de la misma aplicación. Si se habilita split en el futuro, debe implementarse y probarse OAuth y la llave del integrador.
- Ejecutar `node apps/backend/scripts/check-marketplace-card-brick.cjs`, CI completo y pruebas de cobro y conciliación (aprobado, rechazado, 3DS, webhook duplicado/tardío, caída de red, dos solicitudes simultáneas y rechazo cross-tenant).
- Verificar en navegador real la carga del SDK y Status Screen, CSP, reanudación tras cerrar o recargar el modal y la integración de los comprobantes antes de habilitar.
- Confirmar alcance PCI y configuración de seguridad según requisitos del proveedor. El flujo no crea una preferencia ni cambia de medio en una orden directa.

## Política de intentos
El primer intento fija un hash de la solicitud tokenizada y el cobrador en una transacción serializable antes de llamar al proveedor; se usa la misma clave de idempotencia en reintentos. No se permite sustituir el token por otro por ahora. Un rechazo definitivo requiere revisar/cerrar la orden y empezar un pedido nuevo. Una respuesta incierta requiere verificar la orden y pago; no repetir el cargo con otro medio. La reanudación en otra sesión y el manejo de intentos múltiples seguros requieren trabajo adicional antes de activación general.

## Cuotas
El cliente selecciona los planes disponibles que el SDK de Mercado Pago ofrece para su tarjeta (hasta 24 cuotas). No son necesariamente meses sin intereses. El servidor conserva exactamente el número elegido, valida el rango e incluye el importe original de la orden. No se reintenta automáticamente un rechazo definitivo ni una respuesta incierta con otra tarjeta.
