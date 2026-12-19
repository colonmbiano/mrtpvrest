# MRTPVREST Bar 0.4 (beta offline-first)

**Principio:** la base local de la instalación es la única fuente de operación. No se consulta la nube para abrir caja, tomar pedidos, vender, calcular costos, marcar comandas, administrar empleados, actualizar inventario o cerrar turno. El respaldo no sincroniza ventas ni mezcla cajas de diferentes dispositivos.

## Actualización
- Paquete Android: `com.mrtpvrest.bar.admin03` (igual que beta 0.3). versionCode 40. Instalar con la misma clave de pruebas de 0.3 para conservar la base `bar.db`; no desinstalar la versión anterior.
- La base carga el estado versión 3, inicializa una revisión monotónica y conserva registros existentes. SQLite WAL, guardado transaccional de la revisión y tres puntos locales de recuperación (cada 25 revisiones y antes de restauraciones).
- La base local contiene ventas, empleados (PIN protegido), turnos, inventario, recetas, compras, proveedores, reservaciones, bitácora y ajustes. Es una tienda local por dispositivo; las terminales independientes no comparten mesas.
- Una fila de estado JSON se guarda atómicamente en SQLite; una futura versión debe normalizar datos y migrar índices/eventos a tablas separadas para operaciones de gran volumen. No hay sincronización LAN de varias terminales.

## Inventario y costo por receta
1. Crear insumo y elegir unidad base: ml, g, pieza, litro o kg. Ejemplo, tequila = ml.
2. Registrar compra: 1 botella × 750 ml por $450 MXN, proveedor, folio. Esto añade 750 ml y calcula $0.60 por ml.
3. Ficha receta: 45 ml de tequila suma $27 por bebida; agregar ingredientes y cualquier costo directo adicional. Indica un margen objetivo y se muestra un precio sugerido, sin cambiarlo.
4. Al enviar ronda se descuenta el consumo. Al anular una línea sin preparar se revierte la cantidad; en preparación o lista se mantiene el consumo.
5. Nueva compra actualiza promedio ponderado: (costo total de existencia anterior + costo total comprado) / existencia nueva. Si hay stock sin costo, primero debe asignarse una valoración.
6. Se capturan costo, nombre y precio al enviar la comanda; cambios posteriores no alteran el historial. Los reportes separan costos conocidos de los pendientes; utilidad bruta directa estimada, no utilidad neta.
7. Registrar merma/conteo físico con motivo. El inventario es teórico y requiere conciliación de conteos.

## Respaldo opcional
El servicio existente `/api/retail-offline-backups` de MRTPVREST guarda snapshots opacos privados. La app Bar usa identificadores `bar_<uuid>`, sin acceso a operaciones retail. No requiere una migración del backend ni crea ventas en él.

- En Ajustes, el propietario vincula una vez su cuenta autorizada de MRTPVREST. No se guarda su contraseña. El servidor emite un token con alcance por restaurante, instalación y almacén local; se protege con Android Keystore.
- En el dispositivo se genera una clave aleatoria por almacén y se muestra un **código de recuperación privado**. Guardarlo fuera del dispositivo. AES-256-GCM con IV aleatorio y datos autenticados de identidad/revisión; el servidor recibe ciphertext, no el estado del negocio en claro. No enviar el código por chat ni compartirlo.
- Cada guardado aumenta la revisión local. Al estar vinculada la app, se intenta copiar cuando haya conexión, con intervalos y reintentos exponenciales. Se confirma solo con revisión y SHA-256 devueltos por el servidor. El paquete cifrado pendiente conserva su checksum durante un reintento. No se bloquea caja y los inicios de sesión de usuarios locales no usan red.
- La app intenta respaldo mientras está abierta y al reabrirse; no se garantiza transferencia con la aplicación cerrada o Android suspendido. La contraseña solo se necesita para vincular/revincular.
- Para recuperación en otro dispositivo: instalar la misma versión, crear propietario provisional, abrir Ajustes > Recuperar respaldo, proporcionar cuenta del mismo restaurante y código. Confirmar restauración. Los PIN anteriores regresan. El servidor guarda versiones; este cliente recupera la última.
- Copia de archivo local con el selector de Android, importación explícita y puntos de recuperación. La recuperación local pausa la nube hasta volver a vincular voluntariamente. El archivo JSON local no está cifrado; guárdalo en privado. No borrar datos ni desinstalar antes de validar respaldo.
- Límite de respaldo en nube: estado de 18 MB antes de cifrado; la caja sigue local si se supera. Límite de estado local: 48 MB. Revisar retención en el servicio antes de uso masivo.

## Compilación y pruebas
- Android Gradle Plugin 8.5.2, Gradle 8.7, Java 17, SDK 34, minSDK 26. No se comprometen claves privadas al repositorio.
- `cd android && gradle :app:assembleRelease` genera APK sin firmar. Usar el certificado de la beta v0.3 para actualizar en sitio. El flujo CI construye el APK.
- `npm install --no-save --ignore-scripts jsdom@20.0.3` y `node tests/offline.test.cjs` comprueba venta sin red, compras y promedio, receta, costos congelados, corte, usuario/PIN, error de subida, reintento, revisión confirmada y persistencia con un puente Android simulado.
- Pruebas de Android y respaldo real aún requieren un dispositivo conectado, una cuenta autorizada y conexión momentánea. No se cobra tarjeta desde esta beta ni emite CFDI. Las impresoras físicas se deben validar por separado.
