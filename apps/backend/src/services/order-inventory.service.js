const { resolveModifierIngredients } = require('../lib/modifier-consumption');
const { parseVariantsFromItem } = require('../lib/parse-variant');
const { usesPackaging } = require('../lib/order-packaging');

// ─────────────────────────────────────────────────────────────────────────
// expandSubRecipeToIngredients · devuelve los ingredientes finales (hojas)
// que se consumen al usar `qtyRequested` unidades de una SubRecipe.
//
// Ejemplo: SubRecipe "Salsa Verde" rinde 800g, con marginError 5%, e items:
//   - tomate    400g
//   - cebolla   100g
// Si una Recipe pide 100g de Salsa Verde:
//   factor = 100 / 800 = 0.125
//   adjMargen = 0.125 / (1 - 0.05) = 0.131578... (necesitas preparar 5% extra
//   de bruto para obtener 100g netos tras la pérdida)
//   tomate consumido  = 0.131578 × 400 = 52.63g
//   cebolla consumida = 0.131578 × 100 = 13.16g
//
// Recursivo: si un SubRecipeItem apunta a otra SubRecipe (nested), aplica
// el mismo cálculo en cadena. `visited` previene loops; `depth` cap defensivo.
async function expandSubRecipeToIngredients(prisma, subRecipeId, qtyRequested, restaurantId, visited = new Set(), depth = 0, subRecipeCache = null) {
  if (depth > 5) {
    console.warn(`[expandSubRecipe] profundidad ${depth} excedida en ${subRecipeId}`);
    return [];
  }
  if (visited.has(subRecipeId)) {
    console.warn(`[expandSubRecipe] loop detectado en ${subRecipeId}, saltando`);
    return [];
  }
  visited.add(subRecipeId);

  let sub;
  if (subRecipeCache && subRecipeCache.has(subRecipeId)) {
    sub = subRecipeCache.get(subRecipeId);
  } else {
    sub = await prisma.subRecipe.findFirst({
      where: { id: subRecipeId, restaurantId },
      include: { items: { include: { ingredient: true } } },
    });
    if (subRecipeCache) subRecipeCache.set(subRecipeId, sub);
  }
  if (!sub || !sub.items || sub.items.length === 0) return [];

  const yieldQty = Number(sub.yieldQty || 0);
  if (yieldQty <= 0) return [];
  const marginPct = Number(sub.marginErrorPct || 0);
  const adjustedFactor = qtyRequested / yieldQty / Math.max(0.001, 1 - marginPct / 100);

  const out = [];
  for (const item of sub.items) {
    const itemQty = Number(item.qty || 0) * adjustedFactor;
    if (item.ingredientId && item.ingredient) {
      out.push({ ingredient: item.ingredient, qtyToConsume: itemQty });
    } else if (item.nestedSubRecipeId) {
      const nested = await expandSubRecipeToIngredients(
        prisma, item.nestedSubRecipeId, itemQty, restaurantId, new Set(visited), depth + 1, subRecipeCache,
      );
      out.push(...nested);
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────
// discountInventory · descuenta ingredientes consumidos por una orden y
// persiste el snapshot de costo (CMV) en cada OrderItem.
//
// Cambios vs versión legacy:
//   1. Lee `Recipe` (escandallo final) cuando existe, con fallback a la
//      vieja `RecipeItem.menuItemId` directa para items sin Recipe formal.
//   2. Crea `StockMovement` con balanceAfter cacheado + refType='order'.
//   3. Solo escribe en `StockMovement`. El antiguo `InventoryMovement` ya
//      fue retirado tras migrar todos los consumidores (voice-agent +
//      /api/inventory/movements ahora también usan StockMovement).
//   4. Actualiza `OrderItem.costSnapshot` con el CMV unitario al cobrar
//      (snapshot inmutable — reportes históricos no recalculan).
//   5. Expansión recursiva de SubRecipe: si un RecipeItem apunta a una
//      SubRecipe, se calcula el consumo proporcional de cada ingrediente
//      hoja (incluyendo nested SubRecipes hasta profundidad 5).
// resolveRecipeFlatItems · resuelve la receta de un MenuItem (variante en el
// nombre "Producto (Grande)" y/o en notes "Variantes: X" — se parsea con el
// helper central lib/parse-variant, con fallback a la base/legacy) y devuelve la
// lista plana de ingredientes a consumir POR UNIDAD. Compartido por
// discountInventory para el header del platillo O para cada componente de un
// combo — misma lógica.
function chooseRecipeId(recipes, nameForMatch, notesForMatch) {
  if (!recipes || recipes.length === 0) return null;
  const variantRecipes = recipes.filter((r) => r.variantId && r.variant);
  if (variantRecipes.length > 0) {
    const base = recipes.find((r) => !r.variantId);
    // 1) Match exacto contra las variantes registradas en la línea (nombre
    //    "(Grande)" o notes "Variantes: Grande") — cubre el multi-select,
    //    que solo vive en notes y el includes() legacy nunca casaba.
    const parsed = parseVariantsFromItem(nameForMatch, notesForMatch).map((v) => v.toLowerCase());
    let match = parsed.length
      ? variantRecipes.find((r) => parsed.includes(r.variant.name.toLowerCase()))
      : null;
    // 2) Heurística legacy: nombre de la variante contenido en el nombre.
    if (!match) {
      const nm = (nameForMatch || '').toLowerCase();
      match = nm ? variantRecipes.find((r) => nm.includes(r.variant.name.toLowerCase())) : null;
    }
    return (match || base || recipes[0]).id;
  }
  return recipes[0].id; // solo receta base
}

async function prefetchRecipesForMenuItems(prisma, menuItemIds, restaurantId, subRecipeCache) {
  const uniqueIds = [...new Set(menuItemIds.filter(Boolean))];
  if (!uniqueIds.length) {
    return { recipesByMenuItem: new Map(), itemsByRecipeId: new Map(), itemsByMenuItemId: new Map(), subRecipeCache };
  }
  const allRecipes = await prisma.recipe.findMany({
    where: { menuItemId: { in: uniqueIds }, restaurantId, isActive: true },
    select: { id: true, menuItemId: true, variantId: true, variant: { select: { name: true } } },
  });
  const recipesByMenuItem = new Map();
  for (const r of allRecipes) {
    const key = r.menuItemId ?? (uniqueIds.length === 1 ? uniqueIds[0] : null);
    if (!key) continue;
    if (!recipesByMenuItem.has(key)) recipesByMenuItem.set(key, []);
    recipesByMenuItem.get(key).push(r);
  }
  const allRecipeIds = allRecipes.map((r) => r.id);
  const legacyMenuItemIds = uniqueIds.filter((id) => !recipesByMenuItem.has(id));
  const [formalItems, legacyItems] = await Promise.all([
    allRecipeIds.length
      ? prisma.recipeItem.findMany({
          where: { recipeId: { in: allRecipeIds } },
          include: { ingredient: true, recipe: true },
        })
      : Promise.resolve([]),
    legacyMenuItemIds.length
      ? prisma.recipeItem.findMany({
          where: { menuItemId: { in: legacyMenuItemIds }, menuItem: { restaurantId } },
          include: { ingredient: true, recipe: true },
        })
      : Promise.resolve([]),
  ]);
  const itemsByRecipeId = new Map();
  for (const ri of formalItems) {
    if (!itemsByRecipeId.has(ri.recipeId)) itemsByRecipeId.set(ri.recipeId, []);
    itemsByRecipeId.get(ri.recipeId).push(ri);
  }
  const itemsByMenuItemId = new Map();
  for (const ri of legacyItems) {
    const key = ri.menuItemId ?? (legacyMenuItemIds.length === 1 ? legacyMenuItemIds[0] : null);
    if (!key) continue;
    if (!itemsByMenuItemId.has(key)) itemsByMenuItemId.set(key, []);
    itemsByMenuItemId.get(key).push(ri);
  }
  return { recipesByMenuItem, itemsByRecipeId, itemsByMenuItemId, subRecipeCache };
}

async function resolveRecipeFlatItems(prisma, menuItemId, nameForMatch, restaurantId, notesForMatch, cache, prefetched = null) {
  // Memoización opcional: dentro de una misma orden o lote de órdenes, varias
  // líneas del mismo producto/variante no re-resuelven la receta contra la BD.
  const cacheKey = cache ? `${menuItemId}|${nameForMatch || ''}|${notesForMatch || ''}` : null;
  if (cache && cache.has(cacheKey)) return cache.get(cacheKey);

  const subRecipeCache = prefetched?.subRecipeCache || null;
  let chosenRecipeId = null;
  let recipeItems;
  if (prefetched) {
    const recipes = prefetched.recipesByMenuItem.get(menuItemId) || [];
    chosenRecipeId = chooseRecipeId(recipes, nameForMatch, notesForMatch);
    recipeItems = chosenRecipeId
      ? (prefetched.itemsByRecipeId.get(chosenRecipeId) || [])
      : (prefetched.itemsByMenuItemId.get(menuItemId) || []);
  } else {
    const recipes = await prisma.recipe.findMany({
      where: { menuItemId, restaurantId, isActive: true },
      select: { id: true, variantId: true, variant: { select: { name: true } } },
    });
    chosenRecipeId = chooseRecipeId(recipes, nameForMatch, notesForMatch);
    recipeItems = await prisma.recipeItem.findMany({
      where: chosenRecipeId ? { recipeId: chosenRecipeId } : { menuItemId, menuItem: { restaurantId } },
      include: { ingredient: true, recipe: true },
    });
  }
  const flatItems = [];
  let recipeIdSnap = null;
  for (const r of recipeItems) {
    if (r.recipeId && !recipeIdSnap) recipeIdSnap = r.recipeId;
    const wastageFactor = 1 + (Number(r.wastagePercent || 0) / 100);
    const qtyPerUnit = Number(r.quantity) * wastageFactor;
    if (r.ingredientId && r.ingredient) {
      flatItems.push({ ingredient: r.ingredient, qtyToConsumePerUnit: qtyPerUnit });
    } else if (r.subRecipeId) {
      const expanded = await expandSubRecipeToIngredients(prisma, r.subRecipeId, qtyPerUnit, restaurantId, new Set(), 0, subRecipeCache);
      for (const exp of expanded) {
        flatItems.push({ ingredient: exp.ingredient, qtyToConsumePerUnit: exp.qtyToConsume });
      }
    }
  }
  const result = { flatItems, recipeIdSnap };
  if (cache) cache.set(cacheKey, result);
  return result;
}

async function resolveOrderLineItems(prisma, oi, restaurantId) {
      // Combo: descontar las recetas de los COMPONENTES elegidos (cada
      // ComboSelection.optionMenuItemId es un MenuItem real con su receta), NO la
      // receta del header del combo (evita doble/falso conteo). Items normales:
      // su propia receta, con la variante embebida en oi.name. Misma lógica de
      // receta/subreceta vía resolveRecipeFlatItems.
      const comboSels = await prisma.comboSelection.findMany({
        where: { orderItemId: oi.id },
        select: { optionMenuItemId: true },
      });
      const flatItems = [];
      let recipeIdSnap = null;
      if (comboSels.length > 0) {
        for (const cs of comboSels) {
          const r = await resolveRecipeFlatItems(prisma, cs.optionMenuItemId, '', restaurantId);
          flatItems.push(...r.flatItems);
          if (r.recipeIdSnap && !recipeIdSnap) recipeIdSnap = r.recipeIdSnap;
        }
      } else {
        const r = await resolveRecipeFlatItems(prisma, oi.menuItemId, oi.name, restaurantId, oi.notes);
        flatItems.push(...r.flatItems);
        recipeIdSnap = r.recipeIdSnap;
      }

      const oiModifiers = await prisma.orderItemModifier.findMany({
        where: { orderItemId: oi.id },
        select: { name: true, modifierId: true },
      });
      flatItems.push(...await resolveModifierIngredients(
        prisma, restaurantId, oi.menuItemId, oiModifiers, expandSubRecipeToIngredients,
      ));

  return { flatItems, recipeIdSnap };
}

function accumulateOrderInventory(lines, orderId, locationId, orderType, options, state) {
  const { movements, runningStock, orderNeed, snapshotByItem } = state;
  for (const { item: oi, flatItems, recipeIdSnap, isPackagingProduct } of lines) {
    // DINE_IN consumes food, including sauces, but no disposable supplies.
    const applicableItems = flatItems.filter(fi => !fi.ingredient.isPackaging || isPackagingProduct || (usesPackaging(orderType) && !options.packagingCounts));
    if (options.packagingCounts && !isPackagingProduct) {
      const normalLines = lines.filter(l => !l.isPackagingProduct);
      for (const [id, count] of options.packagingCounts) {
        const ingredient = options.packagingIngredients.get(id);
        const amount = line => line.flatItems.filter(f => f.ingredient.id === id).reduce((n, f) => n + f.qtyToConsumePerUnit * Number(line.item.weightKg ?? line.item.quantity), 0);
        const total = normalLines.reduce((n, l) => n + amount(l), 0);
        const share = total > 0 ? amount({ item: oi, flatItems }) / total : Number(normalLines[0]?.item.id === oi.id);
        if (count > 0 && share > 0) applicableItems.push({ ingredient, qtyToConsumePerUnit: count * share / Number(oi.weightKg ?? oi.quantity) });
      }
    }

    // Si dos paths (ingrediente directo + sub-receta) consumen el mismo
    // ingrediente, agregamos las cantidades en una sola operación de
    // descuento — evita race / multiple StockMovements del mismo ingrediente.
    const aggregated = new Map(); // ingredientId → { ingredient, qtyPerUnit }
    for (const fi of applicableItems) {
      const id = fi.ingredient.id;
      const existing = aggregated.get(id);
      if (existing) {
        existing.qtyPerUnit += fi.qtyToConsumePerUnit;
      } else {
        aggregated.set(id, { ingredient: fi.ingredient, qtyPerUnit: fi.qtyToConsumePerUnit });
      }
    }

    let cmvUnitario = 0;

    // Multiplicador del consumo: para productos por peso, la receta está
    // definida POR KG, así que se descuenta proporcional a los kg vendidos
    // (weightKg). Para productos por pieza, por unidades (quantity).
    const consumptionMultiplier = oi.weightKg != null
      ? Number(oi.weightKg)
      : Number(oi.quantity || 1);

    for (const [, { ingredient, qtyPerUnit }] of [...aggregated].sort(([a], [b]) => a.localeCompare(b))) {
      const needed = qtyPerUnit * consumptionMultiplier;
      const unitCost = Number(ingredient.cost || 0);
      cmvUnitario += qtyPerUnit * unitCost; // CMV por 1 unidad del MenuItem

      // Acumular la necesidad del insumo a nivel de TODA la orden (o lote): el
      // decremento real se hace UNA vez por insumo tras el loop (no por línea).
      const acc = orderNeed.get(ingredient.id);
      if (acc) acc.needed += needed;
      else orderNeed.set(ingredient.id, { ingredient, needed });

      // StockMovement por ítem (auditoría) — balanceAfter con saldo en vivo en
      // memoria. Se acumula y se inserta en bloque tras el loop.
      if (!runningStock.has(ingredient.id)) runningStock.set(ingredient.id, Number(ingredient.stock || 0));
      const newStock = runningStock.get(ingredient.id) - needed;
      runningStock.set(ingredient.id, newStock);
      movements.push({
        ingredientId: ingredient.id,
        locationId: ingredient.locationId || locationId,
        delta: -needed,
        unit: ingredient.baseUnit,
        reason: 'SALE',
        refType: 'order',
        refId: orderId,
        balanceAfter: newStock,
        unitCostAtMove: unitCost,
        notes: `Venta orderItem ${oi.id}`,
      });
    }

    // Snapshot de costo por ítem (se persiste batcheado tras el loop).
    snapshotByItem.push({ id: oi.id, costSnapshot: Number(cmvUnitario.toFixed(4)), recipeIdSnap });
  }
}

async function flushInventoryWrites(prisma, restaurantId, cfg, options, state) {
  const { movements, orderNeed, snapshotByItem } = state;

  // 1. Decremento de stock: en producción ejecuta UN solo UPDATE SQL con unnest
  // ordenado por id (evita deadlocks y elimina N roundtrips secuenciales).
  // Cuando solo hay 1 insumo o en mocks sin $queryRawUnsafe, usa updateMany.
  const sortedEntries = [...orderNeed.values()].sort((a, b) => a.ingredient.id.localeCompare(b.ingredient.id));
  const enforceStock = Boolean(cfg?.blockOnInsufficientStock && !options.confirmedExternalPayment);
  if (sortedEntries.length > 1 && typeof prisma.$queryRawUnsafe === 'function') {
    const ids = sortedEntries.map((e) => e.ingredient.id);
    const neededs = sortedEntries.map((e) => Number(e.needed));
    const updatedRows = await prisma.$queryRawUnsafe(
      `UPDATE "Ingredient" AS i
       SET "stock" = i."stock" - v.needed,
           "updatedAt" = NOW()
       FROM (
         SELECT * FROM unnest($1::text[], $2::double precision[]) AS t(id, needed)
         ORDER BY id
       ) AS v
       WHERE i."id" = v.id
         AND i."restaurantId" = $3
         AND (NOT $4::boolean OR v.needed <= 0 OR i."stock" >= v.needed)
       RETURNING i."id" AS id`,
      ids,
      neededs,
      restaurantId,
      enforceStock,
    );
    if (!Array.isArray(updatedRows) || updatedRows.length !== sortedEntries.length) {
      const updatedIds = new Set((updatedRows || []).map((r) => r.id));
      const missing = sortedEntries.find((e) => !updatedIds.has(e.ingredient.id)) || sortedEntries[0];
      throw Object.assign(new Error(`Sin stock suficiente de ${missing.ingredient.name}`), { status: 409 });
    }
  } else {
    for (const { ingredient, needed } of sortedEntries) {
      const changed = await prisma.ingredient.updateMany({
        where: {
          id: ingredient.id, restaurantId,
          ...(enforceStock && needed > 0 ? { stock: { gte: needed } } : {}),
        },
        data: { stock: { decrement: needed } },
      });
      if (!changed.count) throw Object.assign(new Error(`Sin stock suficiente de ${ingredient.name}`), { status: 409 });
    }
  }

  // 2 y 3. StockMovements (createMany) + snapshots de costo (UPDATE SQL masivo
  // o updateMany agrupado) se envían en paralelo tras confirmar el stock.
  const snapGroups = new Map();
  for (const s of snapshotByItem) {
    const key = `${s.costSnapshot}|${s.recipeIdSnap ?? ''}`;
    const g = snapGroups.get(key);
    if (g) g.ids.push(s.id);
    else snapGroups.set(key, { costSnapshot: s.costSnapshot, recipeIdSnap: s.recipeIdSnap, ids: [s.id] });
  }

  const writeTasks = [];
  if (movements.length) {
    writeTasks.push(prisma.stockMovement.createMany({ data: movements }));
  }
  if (snapGroups.size > 1 && typeof prisma.$executeRawUnsafe === 'function') {
    const itemIds = snapshotByItem.map((s) => s.id);
    const costs = snapshotByItem.map((s) => Number(s.costSnapshot));
    const recipeIds = snapshotByItem.map((s) => s.recipeIdSnap ?? null);
    writeTasks.push(
      prisma.$executeRawUnsafe(
        `UPDATE "order_items" AS oi
         SET "costSnapshot" = v.cost,
             "recipeIdSnap" = v.recipe_id
         FROM unnest($1::text[], $2::double precision[], $3::text[]) AS v(id, cost, recipe_id)
         WHERE oi."id" = v.id`,
        itemIds,
        costs,
        recipeIds,
      ),
    );
  } else {
    for (const { costSnapshot, recipeIdSnap, ids } of snapGroups.values()) {
      writeTasks.push(
        prisma.orderItem.updateMany({ where: { id: { in: ids } }, data: { costSnapshot, recipeIdSnap } }),
      );
    }
  }
  if (writeTasks.length) await Promise.all(writeTasks);
}

async function applyInventory(prisma, orderItems, orderId, restaurantId, locationId, orderType, options = {}) {
  if (!Array.isArray(orderItems) || orderItems.length === 0) return;
  if (!locationId) {
    throw Object.assign(new Error('El pedido no tiene sucursal para registrar inventario'), { status: 409 });
  }

  const cfg = options.cfg !== undefined
    ? options.cfg
    : await prisma.restaurantConfig.findUnique({ where: { restaurantId }, select: { blockOnInsufficientStock: true } });
  const lines = options.lines || await resolveInventoryLines(prisma, orderItems, restaurantId);
  const state = {
    movements: [],
    runningStock: new Map(),
    orderNeed: new Map(),
    snapshotByItem: [],
  };
  accumulateOrderInventory(lines, orderId, locationId, orderType, options, state);
  await flushInventoryWrites(prisma, restaurantId, cfg, options, state);
}

// ─────────────────────────────────────────────────────────────────────────
// assertStockAvailable · pre-check de stock ANTES de crear la orden. Recorre las
// líneas resueltas (no necesita orderItem.id: usa _modifiers con nombres) y suma
// el consumo por ingrediente con la MISMA lógica de receta/subreceta/modificador
// que discountInventory. Lanza { code:'INSUFFICIENT_STOCK' } si algún insumo no
// alcanza. Read-only (no escribe). Gate preventivo opt-in
// (RestaurantConfig.blockOnInsufficientStock); NO reemplaza el descuento real,
// que sigue en discountInventory post-cobro. Si la lógica de discountInventory
// cambia, replicarlo aquí (duplicación consciente para no tocar el path legacy).
async function assertStockAvailable(prisma, resolvedItems, restaurantId, orderType = 'TAKEOUT') {
  if (!Array.isArray(resolvedItems) || resolvedItems.length === 0) return;

  const needByIngredient = new Map(); // ingredientId -> { needed, name }
  let explicitPackaging = false;
  const extraIds = new Set((await prisma.menuItem.findMany({ where: { restaurantId, id: { in: resolvedItems.map(l => l.menuItemId) }, isPackagingProduct: true }, select: { id: true } })).map(m => m.id));
  const addNeed = (ingredient, qty) => {
    if (!ingredient || !(qty > 0) || (!usesPackaging(orderType) && !explicitPackaging && ingredient.isPackaging)) return;
    const cur = needByIngredient.get(ingredient.id);
    if (cur) cur.needed += qty;
    else needByIngredient.set(ingredient.id, { needed: qty, name: ingredient.name });
  };

  for (const line of resolvedItems) {
    explicitPackaging = extraIds.has(line.menuItemId);
    const multiplier = line.weightKg != null ? Number(line.weightKg) : Number(line.quantity || 1);
    if (!(multiplier > 0)) continue;

    // Combo: el consumo sale de los COMPONENTES elegidos (no del header); item
    // normal: su propia receta (variante embebida en line.name). Misma lógica de
    // receta/subreceta que discountInventory vía resolveRecipeFlatItems.
    const recipeSources = (line._comboSelections && line._comboSelections.length)
      ? line._comboSelections.map((s) => ({ menuItemId: s.optionMenuItemId, name: '', notes: '' }))
      : [{ menuItemId: line.menuItemId, name: line.name, notes: line.notes }];
    for (const src of recipeSources) {
      const { flatItems } = await resolveRecipeFlatItems(prisma, src.menuItemId, src.name, restaurantId, src.notes);
      for (const fi of flatItems) addNeed(fi.ingredient, fi.qtyToConsumePerUnit * multiplier);
    }

    const modifierItems = await resolveModifierIngredients(
      prisma, restaurantId, line.menuItemId, line._modifiers, expandSubRecipeToIngredients,
    );
    for (const fi of modifierItems) addNeed(fi.ingredient, fi.qtyToConsumePerUnit * multiplier);
  }

  if (needByIngredient.size === 0) return;

  const ids = [...needByIngredient.keys()];
  const stocks = await prisma.ingredient.findMany({
    where: { id: { in: ids }, restaurantId },
    select: { id: true, name: true, stock: true },
  });
  const stockById = new Map(stocks.map((s) => [s.id, s]));
  for (const [id, need] of needByIngredient) {
    const available = Number(stockById.get(id)?.stock || 0);
    if (need.needed > available + 1e-6) {
      const err = new Error(`Sin stock suficiente de "${need.name}".`);
      err.code = 'INSUFFICIENT_STOCK';
      err.ingredientName = need.name;
      throw err;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// restoreInventoryForCancelledOrder · revierte el stock descontado por una
// orden al cancelarla. No recalcula recetas (pueden haber cambiado desde la
// venta): repone exactamente lo que registran los StockMovements SALE de la
// orden, neteado contra reversiones previas (ADJUSTMENT con el mismo ref)
// para que reintentos o dobles llamadas no dupliquen la reposición.
//
// Órdenes que nunca descontaron inventario (web/kiosko/storefront, o items
// sin receta) no tienen movimientos SALE → no-op. La reversión usa reason
// ADJUSTMENT porque el enum no tiene un valor de cancelación; el refType
// 'order' + notes dejan el rastro auditable.
async function restoreInventoryForCancelledOrder(prisma, orderId, restaurantId) {
  if (restaurantId) {
    return prisma.$transaction(async tx => {
      const locked = await tx.order.updateMany({ where: { id: orderId, restaurantId }, data: { updatedAt: new Date() } });
      if (!locked.count) return;
      // Reuse the legacy loop inside the single locked transaction.
      const scoped = { ingredient: tx.ingredient, stockMovement: tx.stockMovement, $transaction: work => work(tx) };
      return restoreInventoryForCancelledOrder(scoped, orderId);
    }, { timeout: 30000 });
  }
  const movements = await prisma.stockMovement.findMany({
    where: { refType: 'order', refId: orderId, reason: { in: ['SALE', 'ADJUSTMENT'] } },
    select: { ingredientId: true, delta: true },
  });
  if (movements.length === 0) return;

  // Neto por ingrediente: SALE aporta negativo, reversiones previas positivo.
  const netByIngredient = new Map();
  for (const m of movements) {
    netByIngredient.set(m.ingredientId, (netByIngredient.get(m.ingredientId) || 0) + Number(m.delta || 0));
  }

  const restorePromises = [];
  for (const [ingredientId, net] of netByIngredient) {
    if (net >= 0) continue; // nada pendiente de reponer
    const toRestore = -net;

    restorePromises.push(
      prisma.$transaction(async (tx) => {
        const updated = await tx.ingredient.update({
          where: { id: ingredientId },
          data: { stock: { increment: toRestore } },
          select: { id: true, stock: true, baseUnit: true, locationId: true },
        });
        await tx.stockMovement.create({
          data: {
            ingredientId,
            locationId: updated.locationId,
            delta: toRestore,
            unit: updated.baseUnit,
            reason: 'ADJUSTMENT',
            refType: 'order',
            refId: orderId,
            balanceAfter: Number(updated.stock),
            notes: 'Reversión por cancelación de orden',
          },
        });
      })
    );
  }
  await Promise.all(restorePromises);
}


// A single transaction owns payment, stock movements and item cost snapshots.
async function resolveInventoryLines(tx, items, restaurantId, options = {}) {
  // Lecturas EN BLOQUE para toda la orden (o lote de órdenes en corte de
  // repartidor): combos y modificadores en un findMany con `in`; recetas
  // prefetched en lote cuando `batchRecipes` está activo y memoizadas por
  // producto/variante.
  const itemIds = items.map(i => i.id);
  const uniqueMenuItemIds = [...new Set(items.map(i => i.menuItemId).filter(Boolean))];
  const [extrasRows, allComboSels, allOiModifiers] = await Promise.all([
    tx.menuItem.findMany({ where: { restaurantId,
      id: { in: uniqueMenuItemIds }, isPackagingProduct: true }, select: { id: true } }),
    tx.comboSelection.findMany({ where: { orderItemId: { in: itemIds } },
      select: { orderItemId: true, optionMenuItemId: true } }),
    tx.orderItemModifier.findMany({ where: { orderItemId: { in: itemIds } },
      select: { orderItemId: true, name: true, modifierId: true } }),
  ]);
  const extras = new Set(extrasRows.map(i => i.id));
  const combosByItem = new Map();
  for (const cs of allComboSels) {
    if (!combosByItem.has(cs.orderItemId)) combosByItem.set(cs.orderItemId, []);
    combosByItem.get(cs.orderItemId).push(cs);
  }
  const modsByItem = new Map();
  for (const om of allOiModifiers) {
    if (!modsByItem.has(om.orderItemId)) modsByItem.set(om.orderItemId, []);
    modsByItem.get(om.orderItemId).push(om);
  }

  const subRecipeCache = new Map();
  let prefetched = null;
  if (options.batchRecipes) {
    const recipeMenuItemIds = [
      ...uniqueMenuItemIds,
      ...allComboSels.map((cs) => cs.optionMenuItemId),
    ];
    prefetched = await prefetchRecipesForMenuItems(tx, recipeMenuItemIds, restaurantId, subRecipeCache);
  }

  const expandSubCached = (p, subId, qty, restId, visited, depth) =>
    expandSubRecipeToIngredients(p, subId, qty, restId, visited, depth, subRecipeCache);

  const recipeCache = new Map();
  const modifierCache = new Map();
  const lines = [];
  for (const oi of items) {
    const comboSels = combosByItem.get(oi.id) || [];
    const flatItems = [];
    let recipeIdSnap = null;
    if (comboSels.length > 0) {
      for (const cs of comboSels) {
        const r = await resolveRecipeFlatItems(tx, cs.optionMenuItemId, '', restaurantId, undefined, recipeCache, prefetched);
        flatItems.push(...r.flatItems);
        if (r.recipeIdSnap && !recipeIdSnap) recipeIdSnap = r.recipeIdSnap;
      }
    } else {
      const r = await resolveRecipeFlatItems(tx, oi.menuItemId, oi.name, restaurantId, oi.notes, recipeCache, prefetched);
      flatItems.push(...r.flatItems);
      recipeIdSnap = r.recipeIdSnap;
    }
    const mods = modsByItem.get(oi.id) || [];
    if (mods.length > 0) {
      const modKey = `${oi.menuItemId}|${mods.map((m) => `${m.modifierId || ''}:${m.name || ''}`).sort().join('|')}`;
      let modFlat = modifierCache.get(modKey);
      if (!modFlat) {
        modFlat = await resolveModifierIngredients(tx, restaurantId, oi.menuItemId, mods, expandSubCached);
        modifierCache.set(modKey, modFlat);
      }
      flatItems.push(...modFlat);
    }
    lines.push({ item: oi, isPackagingProduct: extras.has(oi.menuItemId), flatItems, recipeIdSnap });
  }
  return lines;
}

async function consumePaidOrder(tx, orderId, restaurantId, options = {}) {
  if (!options.alreadyLocked) {
    const locked = await tx.order.updateMany({ where: { id: orderId, restaurantId }, data: { updatedAt: new Date() } });
    if (!locked.count) throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
  }
  const order = (options.order && Array.isArray(options.order.items))
    ? options.order
    : await tx.order.findFirst({ where: { id: orderId, restaurantId }, include: { items: true } });
  if (!order || order.paymentStatus !== 'PAID' || order.status === 'CANCELLED') return;
  const pending = order.items.filter(i => i.costSnapshot == null);
  if (!pending.length) return;
  const [cfg, lines] = await Promise.all([
    tx.restaurantConfig.findUnique({ where: { restaurantId }, select: { blockOnInsufficientStock: true } }),
    resolveInventoryLines(tx, pending, restaurantId, { batchRecipes: true }),
  ]);
  let packagingCounts, packagingIngredients;
  if (pending.length === order.items.length && order.packagingPlan && usesPackaging(order.orderType)) {
    const { describePlan } = require('../lib/order-packaging-plan');
    const description = describePlan(order, lines);
    // Item/recipe changes invalidate a previous draft; use current recipes.
    if (order.packagingPlan.signature === description.signature) {
      packagingCounts = new Map(order.packagingPlan.counts.map(c => [c.ingredientId, c.quantity]));
      const ingredients = await tx.ingredient.findMany({ where: { restaurantId, isPackaging: true,
        id: { in: [...packagingCounts.keys()] }, OR: [{ locationId: null }, { locationId: order.locationId }] } });
      packagingIngredients = new Map(ingredients.map(i => [i.id, i]));
      if ([...packagingCounts.keys()].some(id => !packagingIngredients.has(id))) {
        throw Object.assign(new Error('Revisa los insumos del plan de empaques'), { status: 409 });
      }
    }
  }
  await applyInventory(tx, pending, orderId, restaurantId, order.locationId, order.orderType,
    { ...options, cfg, lines, packagingCounts, packagingIngredients });
}

// Consumo de inventario en lote para múltiples pedidos pagados dentro de una
// sola transacción (p. ej. corte de repartidor o cierre de turno). Evita
// ejecutar N×(lecturas + updates secuenciales) que excedían el timeout P2028
// contra Supabase cross-región cuando un repartidor traía 15-30 entregas.
async function consumePaidOrders(tx, orderIds, restaurantId, options = {}) {
  const uniqueOrderIds = [...new Set((orderIds || []).filter(Boolean))];
  if (!uniqueOrderIds.length) return;
  if (uniqueOrderIds.length === 1) {
    return consumePaidOrder(tx, uniqueOrderIds[0], restaurantId, options);
  }

  if (!options.alreadyLocked) {
    const locked = await tx.order.updateMany({
      where: { id: { in: uniqueOrderIds }, restaurantId },
      data: { updatedAt: new Date() },
    });
    if (locked.count !== uniqueOrderIds.length) {
      throw Object.assign(new Error('Pedido no encontrado'), { status: 404 });
    }
  }

  const orders = await tx.order.findMany({
    where: { id: { in: uniqueOrderIds }, restaurantId },
    include: { items: true },
  });
  const eligible = [];
  const allPendingItems = [];
  for (const order of orders) {
    if (!order || order.paymentStatus !== 'PAID' || order.status === 'CANCELLED') continue;
    const pending = (order.items || []).filter((i) => i.costSnapshot == null);
    if (!pending.length) continue;
    if (!order.locationId) {
      throw Object.assign(new Error('El pedido no tiene sucursal para registrar inventario'), { status: 409 });
    }
    eligible.push({ order, pending });
    for (const oi of pending) allPendingItems.push(oi);
  }
  if (!allPendingItems.length) return;

  const [cfg, allLines] = await Promise.all([
    tx.restaurantConfig.findUnique({ where: { restaurantId }, select: { blockOnInsufficientStock: true } }),
    resolveInventoryLines(tx, allPendingItems, restaurantId, { batchRecipes: true }),
  ]);

  const lineByItemId = new Map(allLines.map((l) => [l.item.id, l]));
  const packagingByOrder = new Map();
  const packagingIngredientIds = new Set();
  const packagingLocationIds = new Set();

  for (const { order, pending } of eligible) {
    if (pending.length === order.items.length && order.packagingPlan && usesPackaging(order.orderType)) {
      const orderLines = pending.map((oi) => lineByItemId.get(oi.id));
      const { describePlan } = require('../lib/order-packaging-plan');
      const description = describePlan(order, orderLines);
      if (order.packagingPlan.signature === description.signature) {
        const counts = new Map(order.packagingPlan.counts.map((c) => [c.ingredientId, c.quantity]));
        packagingByOrder.set(order.id, counts);
        for (const id of counts.keys()) packagingIngredientIds.add(id);
        packagingLocationIds.add(order.locationId);
      }
    }
  }

  let allPackagingIngredients = [];
  if (packagingIngredientIds.size > 0) {
    allPackagingIngredients = await tx.ingredient.findMany({
      where: {
        restaurantId,
        isPackaging: true,
        id: { in: [...packagingIngredientIds] },
        OR: [{ locationId: null }, { locationId: { in: [...packagingLocationIds] } }],
      },
    });
  }

  const state = {
    movements: [],
    runningStock: new Map(),
    orderNeed: new Map(),
    snapshotByItem: [],
  };

  for (const { order, pending } of eligible) {
    const orderLines = pending.map((oi) => lineByItemId.get(oi.id));
    let packagingCounts;
    let packagingIngredients;
    if (packagingByOrder.has(order.id)) {
      packagingCounts = packagingByOrder.get(order.id);
      packagingIngredients = new Map(
        allPackagingIngredients
          .filter((i) => i.locationId == null || i.locationId === order.locationId)
          .map((i) => [i.id, i]),
      );
      if ([...packagingCounts.keys()].some((id) => !packagingIngredients.has(id))) {
        throw Object.assign(new Error('Revisa los insumos del plan de empaques'), { status: 409 });
      }
    }
    accumulateOrderInventory(
      orderLines,
      order.id,
      order.locationId,
      order.orderType,
      { ...options, packagingCounts, packagingIngredients },
      state,
    );
  }

  await flushInventoryWrites(tx, restaurantId, cfg, options, state);
}

// Compatibility entry point: never consumes an unpaid order, even on replay.
async function discountInventory(prisma, orderItems, orderId, restaurantId, locationId) {
  if (!orderItems?.length || !locationId) return;
  return prisma.$transaction(tx => consumePaidOrder(tx, orderId, restaurantId), { timeout: 30000 });
}

module.exports = { resolveOrderLineItems, resolveInventoryLines, consumePaidOrder, consumePaidOrders, discountInventory,
  assertStockAvailable, restoreInventoryForCancelledOrder, resolveRecipeFlatItems };
