# Master Ruleta — operación y liberación controlada

## Estado
La campaña inicial se crea apagada. Este documento no autoriza su activación. No se aplicaron migraciones ni cambios de precios, recetas, existencias o configuración en la base de producción.

## Borrador de campaña (catálogo consultado el 3 de diciembre de 2026, hora de México)

| Premio | Probabilidad inicial | Artículo/modificador | Compra mínima | Valor máximo / reserva estimada |
|---|---:|---|---:|---:|
| Extra queso | 25% | Burger de Res Clásica, extra queso | $70 | $15 |
| Descuento 10% | 20% | Cuenta elegible | $150 | $30 |
| Extra papas | 15% | Extra papas, receta actual 150 g | $100 | $30 |
| Refresco | 10% | Refrescos 600ml | $120 | $35 |
| Descuento 15% | 5% | Cuenta elegible | $200 | $45 |
| Rebanada de postre | 4% | Postres (Rebanada) | $150 | $45 |
| 2x1 | 5% | Refrescos 600ml | $0, comprar dos unidades | $35 |
| Burger gratis | 1% | Burger de Res Clásica | $150 | $70 |
| Sin premio | 15% | — | — | $0 |

La compra mínima de producto/extra/2x1 excluye el valor descontado. Los porcentajes tienen tope monetario. La reserva inicial usa el valor de venta como aproximación conservadora; no es el costo real de receta. Se propusieron 20 premios por día, 50 en total, y $1,000 MXN de reserva total. No se garantizan 50 premios si se alcanza primero la reserva. Una participación por teléfono cada siete días, cupones válidos siete días. Al agotar un premio, el resultado se convierte en sin premio, sin aumentar la probabilidad de otro premio.

## Antes de activar
- Verificar en el catálogo que las asociaciones de la migración siguen disponibles. Elegir la porción exacta: Extra papas tiene receta de 150 g (no 300 g); Papas a la Francesa no tiene receta activa localizada.
- Confirmar costos de Refrescos 600ml (las variantes consultadas muestran costo 0) y Postres (Rebanada) (ingrediente con costo 0). No asumir que un costo 0 significa gratuidad de insumos. Revisar costeo de variantes, queso y empaques. No sustituir la receta ni actualizar existencias por esta campaña.
- Confirmar topes, compra mínima, fechas, límites y presupuesto de piloto. Las mejoras/variantes premium pagan diferencia.
- Completar bases y aviso de privacidad con datos del responsable, finalidad, derechos y reglas de la promoción. Confirmar requisitos legales aplicables antes de aprobar. No vincular la ruleta a dejar reseñas.
- Configurar proveedor OTP Twilio Verify en entorno de pruebas y luego de producción (secretos exclusivamente en backend). No guardar claves en GitHub ni en NEXT_PUBLIC.
- Confirmar las pruebas específicas de PostgreSQL: OTP simulado, emisión y reintentos, doble canje, inventario, vencimiento, reversión. Probar con dos terminales. Probar con un SMS real y cámara Android/iOS; no usar números de clientes para pruebas.
- Confirmar que el QR ya impreso abre Conecta y que la promoción desactivada conserva menú, WhatsApp y ubicación.

## Uso en caja
1. Abrir ticket de mesa o para llevar; agregar el producto/extra correspondiente. Para venta nueva o ronda sin guardar, preparar la cuenta con el botón de canje. Si la red falla, reintentar la misma preparación; revisar Tickets abiertos antes de crear otro ticket.
2. Escanear QR (cámara, foto o lector tipo teclado) o introducir folio. Validación exclusivamente en línea. Las imágenes se decodifican localmente.
3. Verificar premio, total, forma de pago y saldo. El canje se confirma al cobrar; no acumula promociones, puntos ni otros descuentos.
4. Si falla el cobro, no entregar un segundo premio ni crear otra cuenta: comprobar si se confirmó el pedido y reintentar con el mismo folio. Anulación/reembolso total invalida cupón; no reemisión automática.
5. Conciliar al cierre los canjes en Marketing → Ruleta de premios. Costos sin snapshot confiable permanecen estimados.

## Configuración y rollback
- Migración Prisma con esquema privado, RLS y revocaciones de acceso. Aplicar primero en PostgreSQL de pruebas.
- REWARD_WHEEL_SCHEMA_READY=true solo tras verificar que las tablas y los permisos existen. REWARD_WHEEL_RELEASE_READY=true solo tras pruebas, verificación legal y proveedor OTP configurado.
- REWARD_HASH_SECRET (estable, aleatorio y >=32 caracteres), REWARD_VERIFY_KEY, REWARD_VERIFY_SECRET, REWARD_VERIFY_SERVICE.
- La configuración de prueba no debe apuntar a la base real; OTP simulado nunca en producción.
- Para pausar nuevas participaciones, desactivar campaña o REWARD_WHEEL_RELEASE_READY; mantener esquema y registros para validar los cupones ya emitidos. No borrar la migración ni las tablas con datos. Conservar historial para conciliación.
