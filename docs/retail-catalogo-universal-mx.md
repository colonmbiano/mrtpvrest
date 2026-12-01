# Catálogo universal MX — Retail

Fuente: [codigos-barras-mx](https://github.com/Minepacman/codigos-barras-mx), catálogo JSONL UTF-8.
Contiene información de Open Food Facts, disponible bajo la Open Database License (ODbL).
Datos ODbL 1.0 y DbCL 1.0; consultar [licencia de origen](https://github.com/Minepacman/codigos-barras-mx/blob/main/LICENSE-DATOS.md). No se copian imágenes. El catálogo de referencia está separado del inventario privado; no publicar una base derivada con una licencia incompatible.

## Operación
En Administración Retail > Catálogo > Nuevo producto, escanear EAN-8, UPC-A o EAN-13 y pulsar Enter en el campo de código o Buscar en catálogo universal. Confirmar el nombre, categoría, marca y presentación; capturar costo y precio de venta. El alta crea producto, SKU y saldo cero para la sucursal autorizada en una transacción. No precarga productos en los comercios ni sustituye sus precios, stock o ventas.

El backend obtiene el JSONL al primer uso, lo conserva en memoria y vuelve a consultar después de 24 horas (la fuente publica actualizaciones semanales). Si falla una actualización, conserva la última copia en memoria; si nunca pudo descargarla, responde 503. Para un servidor sin acceso a la fuente, descargar el archivo original, verificar los checksums publicados por el proveedor y configurar RETAIL_UNIVERSAL_CATALOG_FILE con su ruta absoluta. Actualizar esa copia local externamente y reemplazarla de forma atómica. No se transmite el código consultado a la fuente externa. No se requiere migración de BD.

## Consulta offline y búsqueda
En giro ABARROTES, el alta permite buscar por nombre, marca, categoría o contenido (hasta 30 coincidencias). El botón Descargar catálogo guarda la copia de referencia completa en IndexedDB en la terminal; Actualizar copia offline reemplaza una copia anterior solamente tras una respuesta completa y vigente del backend. El usuario puede consultar esa copia sin conexión desde la pantalla disponible, pero el alta real sigue requiriendo backend, que valida la sucursal y los duplicados. El catálogo no contiene datos privados de ningún negocio. Se conserva una copia por origen de la app; no hay garantía de persistencia si el usuario borra datos del navegador. Esta fase no garantiza arrancar toda la aplicación offline, ni el soporte de Windows 7.
 
## Validación previa a despliegue
- Ejecutar desde la raíz: node --test apps/backend/scripts/retail-universal-catalog.test.cjs
- Ejecutar typecheck/build del frontend y pruebas de las rutas retail.
- Verificar la descarga real, conteo, formato y licencia de la versión de origen; los datos colaborativos pueden contener errores de nombres, categorías o presentaciones.
- Probar con dos tenants: mismo código en negocios diferentes, rechazo de duplicado dentro de un tenant, autorización de sucursal y rollback ante error.
- Probar lectura de EAN-8, UPC-A, EAN-13 y captura manual cuando no hay coincidencia.
- Verificar en una sucursal de prueba que el saldo inicial es cero, el producto aparece en catálogo y el POS lo reconoce tras sincronizar.
- Revisar obligaciones ODbL antes de distribución comercial.

## Alcance pendiente
La copia local y la búsqueda por nombre ya están implementadas para consultas en la pantalla de alta. Pendientes: pruebas reales de IndexedDB y arranque offline, alta offline con conciliación, integración con el flujo directo del escáner de caja, exportación/importación masiva, imágenes con atribución, fuentes adicionales y actualización persistente automática. La CI del PR comprueba sintaxis, pruebas unitarias, fuente real y tipos del frontend. No desplegar sin resultados y prueba integral de dos tenants.
