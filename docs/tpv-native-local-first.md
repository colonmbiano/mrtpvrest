# TPV local-first — migración por fases

Objetivo operativo: vender como una caja autónoma; la red solo transporta operaciones ya registradas y trae cambios externos. SQLite es una decisión de MRTPVREST, no una afirmación sobre el motor interno de Loyverse.

## Fase 1 (esta rama)

- Plugin Android propio, SQLite privado, escritura transaccional de la cola y la proyección de cuentas como un snapshot. Sin dependencias npm nuevas.
- En el primer inicio con el plugin, leer y fusionar la cola IndexedDB/localStorage existente, normalizarla y confirmar el commit en SQLite. Si la lectura anterior falla, no crear una base vacía. Una vez inicializada SQLite, no volver a importar las copias viejas. La copia IndexedDB queda preservada.
- Pedidos independientes de mostrador/domicilio con proyección completa se registran primero en SQLite, aun con Internet; el sincronizador usa los identificadores idempotentes existentes. Las mesas compartidas, operaciones externas e integraciones conservan sus protecciones existentes.
- Web y APK anteriores sin plugin conservan IndexedDB. **No volver a una APK o bundle OTA que ignore SQLite después de haber migrado una terminal**: se requiere una estrategia explícita de exportación/conciliación y comprobación de pendientes. La actualización debe distribuir APK y JS compatibles juntos.
- No es todavía una base relacional de entidades ni un reemplazo completo de los flujos de caja.

## Fases siguientes, antes de activar en producción general

1. Convertir el snapshot en tablas de órdenes, líneas, pagos, turnos, movimientos y outbox con transacciones atómicas e índices por sucursal; conservar UUID, aliases y estados de rechazo.
2. Validar las reglas de importes/promociones localmente y usar claves de idempotencia estables para cada intento, incluyendo cierre y pagos mixtos.
3. Abrir y cerrar turnos localmente; conciliar cierres con el servidor, sin descartes silenciosos, sin depender de la red; mantener auditoría y saldo local.
4. Spool durable de impresiones LAN y coordinación de KDS/pedidos QR; definir un dispositivo propietario por cuenta o gateway LAN para múltiples terminales.
5. Proteger el almacenamiento en dispositivo (política de backup, cifrado según modelo de amenaza, acceso por PIN), exportación de diagnóstico sin PII y recuperación ante disco lleno.
6. Prueba física de migración y jornada offline: actualizar APK con pedidos/pagos pendientes, apagar a mitad de escritura, reiniciar, reconectar, comparar recibos, totales y corte, verificar ausencia de duplicados y probar impresoras. Hacer piloto en una caja y conservar la vía de conciliación antes de ampliar el despliegue.

No marcar lista una venta únicamente en RAM. Si no es posible confirmar escritura durable, conservar el ticket visible y avisar. No sustituir la base nativa por una copia vacía o antigua ante un error de E/S.
