/**
 * @jest-environment node
 *
 * Entorno node a propósito: la lógica de printer-tcp es pura (texto + bytes)
 * y el caso "sin canvas" depende de que document/Image NO existan. En jsdom
 * `new Image()` existe pero jamás dispara onload/onerror (jsdom no carga
 * recursos), así que loadImage dejaba el test colgado hasta el timeout.
 */
const connect = jest.fn().mockResolvedValue({ client: 7 });
const send = jest.fn().mockResolvedValue(undefined);
const disconnect = jest.fn().mockResolvedValue({ client: 7 });

const sendRawBluetooth = jest.fn().mockResolvedValue(undefined);
const isBluetoothPrinterUsableHere = jest.fn().mockResolvedValue(true);
jest.mock("../printer-bluetooth", () => ({ sendRawBluetooth, isBluetoothPrinterUsableHere }));

jest.mock("capacitor-tcp-socket", () => ({
  TcpSocket: { connect, send, disconnect },
}));

import {
  printKitchenTickets,
  printCustomerReceipt,
  buildCustomerReceipt,
  receiptItemPricing,
  receiptItemLineTotal,
  buildKitchenTicket,
  comboKitchenDetail,
  explodeCombosForKitchen,
  paymentLabel,
  withLabel,
  formatProductLine,
  ivaBreakdown,
  splitItemsBySeat,
  printSplitReceipts,
  packRaster,
  isValidIPv4,
  sanitizeIp,
  sendRawTcp,
  printTestTicket,
  canPrintKitchenHere,
  buildShiftCloseTicket,
  CMD,
  payloadToBytes,
  type ReceiptInput,
  type PrinterRecord,
  type ShiftCloseTicketInput,
} from "@/lib/printer-tcp";

beforeEach(() => {
  connect.mockClear();
  send.mockClear();
  disconnect.mockClear();
  sendRawBluetooth.mockClear();
  isBluetoothPrinterUsableHere.mockReset().mockResolvedValue(true);
});

const CASHIER: PrinterRecord = {
  id: "c1", name: "Caja", type: "CASHIER", ip: "192.168.1.100", port: 9100,
  connectionType: "NETWORK", isActive: true,
};

const baseReceipt: ReceiptInput = {
  orderNumber: "1234",
  orderType: "DINE_IN",
  tableNumber: "Mesa 12",
  // `price` ya incluye los modificadores de pago (135 base + 30 Papas Extra = 165),
  // igual que order_item.price del backend y el unitPrice del carrito local.
  items: [{ name: "Boneless", quantity: 1, price: 165, modifiers: [{ name: "Papas Extra", priceAdd: 30 }] }],
  subtotal: 165,
  total: 165,
  paymentMethod: "CARD",
};

describe("validación de IP", () => {
  it("acepta IPv4 válidas y rechaza hostnames/typos", () => {
    expect(isValidIPv4("192.168.1.84")).toBe(true);
    expect(isValidIPv4("0.0.0.0")).toBe(true);
    expect(isValidIPv4("192.168.1.84 ")).toBe(false); // espacio
    expect(isValidIPv4("192.168.1")).toBe(false);     // incompleta
    expect(isValidIPv4("192.168.1.300")).toBe(false); // octeto > 255
    expect(isValidIPv4("EPSON-TM20")).toBe(false);    // hostname
    expect(isValidIPv4("192,168.1.84")).toBe(false);  // coma
  });

  it("sanitizeIp quita whitespace interno y de bordes (registros viejos)", () => {
    expect(sanitizeIp(" 192.168.1.84 ")).toBe("192.168.1.84");
    expect(sanitizeIp("192.168. 1.84")).toBe("192.168.1.84");
    expect(sanitizeIp(null)).toBe("");
  });

  it("sendRawTcp limpia espacios de IPs guardadas y conecta con la IP sana", async () => {
    await sendRawTcp({ ip: " 192.168.1.84 ", port: 9100 }, "x");
    expect(connect).toHaveBeenCalledWith({ ipAddress: "192.168.1.84", port: 9100 });
  });

  it("sendRawTcp rechaza IP inválida con mensaje claro, sin tocar el socket", async () => {
    await expect(sendRawTcp({ ip: "EPSON-TM20", port: 9100 }, "x")).rejects.toThrow(/IP de impresora invalida/);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("payloadToBytes (transporte WebUSB desde Chrome)", () => {
  it("convierte texto a bytes ASCII (1 byte por carácter, sin acentos)", () => {
    // normalizeThermalText descompone acentos y descarta lo no-ASCII, igual que
    // el envío TCP utf8. "Café" → "Cafe" (4 bytes).
    const bytes = payloadToBytes("Café\n");
    expect(Array.from(bytes)).toEqual([0x43, 0x61, 0x66, 0x65, 0x0a]);
  });

  it("preserva los comandos ESC/POS crudos (ESC p = pulso de cajón)", () => {
    // ESC p 0 25 120 — el kick del cajón; todos los bytes ≤ 0x7F sobreviven.
    const bytes = payloadToBytes("\x1Bp\x00\x19\x78");
    expect(Array.from(bytes)).toEqual([0x1b, 0x70, 0x00, 0x19, 0x78]);
  });

  it("preserva los segmentos binarios (raster del logo) sin corromper bytes > 0x7F", () => {
    const raster = Uint8Array.from([0x00, 0xff, 0x80, 0x1d]);
    const bytes = payloadToBytes(["A", raster, "B"]);
    expect(Array.from(bytes)).toEqual([0x41, 0x00, 0xff, 0x80, 0x1d, 0x42]);
  });
});

describe("recibo :: bugs de texto", () => {
  it("no duplica el label de Mesa ('Mesa Mesa 12')", () => {
    expect(withLabel("Mesa", "Mesa 12")).toBe("Mesa 12");
    expect(withLabel("Mesa", "12")).toBe("Mesa 12");
    const out = buildCustomerReceipt(baseReceipt);
    expect(out).toContain("Mesa 12");
    expect(out).not.toContain("Mesa Mesa");
  });

  it("traduce el método de pago a español (CARD → TARJETA)", () => {
    expect(paymentLabel("CARD")).toBe("TARJETA");
    expect(paymentLabel("CASH")).toBe("EFECTIVO");
    expect(paymentLabel("TRANSFER")).toBe("TRANSFERENCIA");
    expect(paymentLabel("CARD_PRESENT")).toBe("TARJETA");
    const out = buildCustomerReceipt(baseReceipt);
    expect(out).toContain("TARJETA");
    expect(out).not.toContain("Pagado con: CARD");
  });

  it("envuelve nombres largos a segunda línea con sangría (no trunca con …)", () => {
    const out = formatProductLine(1, "Hamburguesa Hawaiana Doble Con Piña", "$199.00", 32);
    expect(out).not.toContain("…");
    expect(out).toContain("Hawaiana");
    expect(out).toContain("Doble"); // conserva la info completa, no la corta
    // hay al menos un salto de línea extra (segunda línea sangrada)
    expect(out.split("\n").filter(Boolean).length).toBeGreaterThan(1);
  });
});

describe("recibo :: desglose IVA incluido", () => {
  it("subtotal = total/1.16, iva = total - subtotal", () => {
    expect(ivaBreakdown(116)).toEqual({ subtotal: 100, iva: 16 });
    const { subtotal, iva } = ivaBreakdown(485);
    expect(subtotal).toBe(418.1);
    expect(iva).toBe(66.9);
    expect(subtotal + iva).toBeCloseTo(485, 2);
  });

  it("imprime Subtotal, IVA (16% incl.) y TOTAL", () => {
    const out = buildCustomerReceipt({ ...baseReceipt, total: 116, subtotal: 116 });
    expect(out).toContain("Subtotal:");
    expect(out).toContain("IVA (16% incl.):");
    expect(out).toContain("TOTAL:");
  });
});

// Extrae el importe ("$xxx.xx") que sigue a la primera aparición de `label`
// dentro del texto ESC/POS del recibo. Sirve para afirmar sobre el renglón
// TOTAL / Subtotal / Envío sin depender del padding exacto.
function amountAfter(receipt: string, label: string): number | null {
  const line = receipt.split("\n").find((l) => l.includes(label));
  if (!line) return null;
  const g1 = line.match(/\$\s?([\d,]+\.\d{2})/)?.[1];
  return g1 ? Number(g1.replace(/,/g, "")) : null;
}

describe("recibo :: venta por peso", () => {
  it("conserva el peso Decimal al reimprimir y desglosa 1.5 kg a $299/kg", () => {
    const items = [
      { name: "Costillas BBQ", ...receiptItemPricing({ quantity: 1, price: 299, weightKg: "1.500", subtotal: "448.50" }) },
      { name: "Costillas mango", ...receiptItemPricing({ quantity: 1, price: 299, weightKg: "1.000", subtotal: 299 }) },
      { name: "Macarrones", ...receiptItemPricing({ quantity: 1, price: 159, weightKg: null, subtotal: 159 }) },
    ];
    const subtotal = items.reduce((sum, item) => sum + receiptItemLineTotal(item), 0);
    const out = buildCustomerReceipt({ ...baseReceipt, items, subtotal, total: subtotal, paid: false });
    expect(items[0]!.weightKg).toBe(1.5);
    expect(amountAfter(out, "Costillas BBQ")).toBe(448.5);
    expect(out).toContain("1.5 kg x $299.00/kg");
    expect(amountAfter(out, "Costillas mango")).toBe(299);
    expect(amountAfter(out, "Macarrones")).toBe(159);
    expect(amountAfter(out, "Pendiente de cobro")).toBe(906.5);
    const paid = buildCustomerReceipt({ ...baseReceipt, items, subtotal, total: subtotal, paid: true });
    expect(amountAfter(paid, "TOTAL:")).toBe(906.5);
  });

  it("calcula por peso si no hay subtotal guardado; las piezas siguen por cantidad", () => {
    expect(receiptItemLineTotal({ name: "Costillas", ...receiptItemPricing({ quantity: 1, unitPrice: 299, weightKg: 0.5 }) })).toBe(149.5);
    expect(receiptItemLineTotal({ name: "Tacos", ...receiptItemPricing({ quantity: 3, price: 35 }) })).toBe(105);
    expect(receiptItemLineTotal({ name: "Boneless", quantity: 1, price: 165, modifiers: [{ name: "Papas Extra", priceAdd: 30 }] })).toBe(165);
  });

  it("prorratea peso e importe sin multiplicar dos veces en las cuentas compartidas", () => {
    const item = { name: "Costillas", ...receiptItemPricing({ quantity: 1, price: 299, weightKg: "1.500", subtotal: 448.5 }) };
    const seats = splitItemsBySeat([item], 2);
    expect(seats.map(seat => seat.subtotal)).toEqual([224.25, 224.25]);
    expect(seats[0]!.items[0]).toMatchObject({ weightKg: 0.75, price: 299, subtotal: 224.25 });
    const out = buildCustomerReceipt({ ...baseReceipt, items: seats[0]!.items, subtotal: 224.25, total: 224.25 });
    expect(amountAfter(out, "Costillas")).toBe(224.25);
    expect(out).toContain("0.75 kg x $299.00/kg");
  });
});

describe("recibo :: envío (DELIVERY) desglosado y cuadrado", () => {
  it("imprime el renglón 'Envío:' y productos + envío = TOTAL", () => {
    // Pedido a domicilio: productos $245 + envío $20 = $265.
    const out = buildCustomerReceipt({
      orderNumber: "454457",
      orderType: "DELIVERY",
      items: [
        { name: "Refrescos 600ml", quantity: 1, price: 35 },
        { name: "Alitas", quantity: 1, price: 105 },
        { name: "Taco", quantity: 3, price: 35 },
      ],
      subtotal: 245,
      deliveryFee: 20,
      total: 265, // 245 productos + 20 envío
      paymentMethod: "CASH",
    });
    expect(out).toContain("Envío:");
    expect(amountAfter(out, "Envío:")).toBe(20);
    expect(amountAfter(out, "TOTAL:")).toBe(265);
  });

  it("sin envío no imprime el renglón 'Envío:'", () => {
    const out = buildCustomerReceipt({ ...baseReceipt, orderType: "DELIVERY" });
    expect(out).not.toContain("Envío:");
  });

  it("IVA del envío configurable: deliveryFeeTaxed=false saca el envío de la base", () => {
    const base = {
      orderNumber: "1", orderType: "DELIVERY" as const,
      items: [{ name: "X", quantity: 1, price: 100 }],
      subtotal: 100, deliveryFee: 16, total: 116, paymentMethod: "CASH",
    };
    // Con IVA (default): base gravable = 116/1.16 = 100, IVA = 16.
    const conIva = buildCustomerReceipt({ ...base, deliveryFeeTaxed: true });
    expect(amountAfter(conIva, "IVA (16% incl.):")).toBe(16);
    // Sin IVA en envío: base gravable = (116-16)/1.16 = 86.21, IVA = 13.79.
    const sinIva = buildCustomerReceipt({ ...base, deliveryFeeTaxed: false });
    expect(amountAfter(sinIva, "IVA (16% incl.):")).toBe(13.79);
    // El TOTAL no cambia por el tratamiento de IVA.
    expect(amountAfter(sinIva, "TOTAL:")).toBe(116);
  });
});

describe("recibo :: bloque de factura (QR)", () => {
  it("emite el QR y el folio sólo cuando showInvoiceQr + invoiceUrl", () => {
    const sin = buildCustomerReceipt(baseReceipt);
    expect(sin).not.toContain("¿Quieres tu factura?");
    const con = buildCustomerReceipt({
      ...baseReceipt,
      showInvoiceQr: true,
      invoiceUrl: "https://facturacion.masterburguers.com",
      invoiceFolio: "MB-00123",
    });
    expect(con).toContain("¿Quieres tu factura?");
    expect(con).toContain("facturacion.masterburguers.com");
    expect(con).toContain("MB-00123");
  });
});

describe("comanda :: título = nombre/mesa, sin 'COMANDA'", () => {
  // Códigos ESC/POS crudos: doble ancho/alto (GS ! 0x11) y negritas (ESC E 1).
  // Se declaran aquí para poder afirmar QUÉ línea sale en grande, no solo que
  // el texto aparezca.
  const DOUBLE_ON = "\x1d!\x11";
  const BOLD_ON = "\x1bE\x01";

  it("imprime Mesa/cliente arriba y NO el título 'COMANDA' por defecto", () => {
    const out = buildKitchenTicket({
      orderType: "DINE_IN",
      tableNumber: "Mesa 5",
      customerName: "Ana",
      orderNumber: "1042",
      items: [{ name: "Taco", quantity: 1, price: 20 }],
    });
    expect(out).not.toContain("COMANDA");
    expect(out).toContain("Mesa 5");          // sin duplicar "Mesa"
    expect(out).not.toContain("Mesa Mesa");
    expect(out).toContain("Ana");
    // El nombre/mesa va ANTES del número de orden (es el título).
    expect(out.indexOf("Mesa 5")).toBeLessThan(out.indexOf("#1042"));
    // La MESA va primero y en grande; el cliente debajo y en tamaño normal.
    expect(out.indexOf("Mesa 5")).toBeLessThan(out.indexOf("Ana"));
    expect(out).toContain(DOUBLE_ON + BOLD_ON + "Mesa 5\n");
    expect(out).not.toContain(DOUBLE_ON + BOLD_ON + "Ana\n");
  });

  it("sin mesa (para llevar) el NOMBRE toma el lugar grande", () => {
    const out = buildKitchenTicket({
      orderType: "TAKEOUT",
      customerName: "Ana",
      items: [{ name: "Taco", quantity: 1, price: 20 }],
    });
    expect(out).toContain(DOUBLE_ON + BOLD_ON + "Ana\n");
  });

  it("respeta un header explícito si el negocio lo configura", () => {
    const out = buildKitchenTicket({
      tableNumber: "3",
      items: [{ name: "X", quantity: 1, price: 1 }],
      config: { header: "COCINA CENTRAL" },
    });
    expect(out).toContain("COCINA CENTRAL");
  });
});

describe("comanda :: desglose de combo/promo (kitchenDetail)", () => {
  it("imprime el desglose entre paréntesis bajo el nombre cuando viene kitchenDetail y el toggle está activo", () => {
    const out = buildKitchenTicket({
      orderType: "TAKEOUT",
      config: { showItemDescription: true },
      items: [
        {
          name: "Botana de Papás",
          quantity: 1,
          price: 329,
          kitchenDetail: "1 kg de alitas + papas gajo + 2 cervezas",
        },
      ],
    });
    expect(out).toContain("Botana de Papás");
    expect(out).toContain("(1 kg de alitas + papas gajo + 2 cervezas)");
  });

  it("con el toggle apagado (default) NO imprime el desglose aunque venga kitchenDetail", () => {
    const out = buildKitchenTicket({
      orderType: "TAKEOUT",
      items: [
        {
          name: "Botana de Papás",
          quantity: 1,
          price: 329,
          kitchenDetail: "1 kg de alitas + papas gajo + 2 cervezas",
        },
      ],
    });
    expect(out).toContain("Botana de Papás");
    expect(out).not.toContain("(1 kg de alitas + papas gajo + 2 cervezas)");
  });

  it("sin kitchenDetail no agrega sub-línea (productos normales quedan limpios)", () => {
    const out = buildKitchenTicket({
      items: [{ name: "Burger de Res Clásica", quantity: 1, price: 92 }],
    });
    expect(out).toContain("Burger de Res Clásica");
    expect(out).not.toContain("(");
  });

  it("comboKitchenDetail solo devuelve descripción cuando el item es promo", () => {
    expect(
      comboKitchenDetail({ isPromo: true, description: "alitas + 2 cervezas" }),
    ).toBe("alitas + 2 cervezas");
    // Producto normal con descripción de menú → no se imprime en cocina.
    expect(
      comboKitchenDetail({ isPromo: false, description: "viene con papas fritas" }),
    ).toBeNull();
    expect(comboKitchenDetail({ isPromo: true, description: "  " })).toBeNull();
    expect(comboKitchenDetail(null)).toBeNull();
  });
});

describe("comanda :: formato de modificadores y platillos", () => {
  const input = {
    items: [
      {
        name: "Hamburguesa",
        quantity: 1,
        price: 100,
        modifiers: [{ name: "Sin cebolla", priceAdd: 0 }],
      },
      { name: "Papas", quantity: 1, price: 40 },
    ],
  };

  it("sólo invierte modificadores cuando el toggle está activo", () => {
    const normal = buildKitchenTicket(input);
    const inverted = buildKitchenTicket({
      ...input,
      config: { kitchenInvertModifiers: true },
    });

    expect(normal).not.toContain(CMD.INVERT_ON);
    expect(inverted).toContain(CMD.INVERT_ON + " [-] SIN cebolla ");
  });

  it("aplica letra grande a modificadores", () => {
    const out = buildKitchenTicket({
      ...input,
      config: { kitchenModifiersFontSize: "large" },
    });

    expect(out).toContain(CMD.DOUBLE_ON + "[-] SIN cebolla" + CMD.DOUBLE_OFF);
  });

  it("agrega un separador entre platillos", () => {
    const withoutSeparator = buildKitchenTicket(input);
    const withSeparator = buildKitchenTicket({
      ...input,
      config: { kitchenItemSeparator: true },
    });
    const countLines = (value: string) => value.split(CMD.LINE).length - 1;

    expect(countLines(withSeparator)).toBe(countLines(withoutSeparator) + 1);
  });
});

describe("recibo :: logo (raster ESC/POS)", () => {
  it("packRaster genera GS v 0 + dimensiones + bits correctos", () => {
    // 8x1, patrón 1010_1010 → un byte 0xAA tras la cabecera de 8 bytes.
    const out = packRaster([1, 0, 1, 0, 1, 0, 1, 0], 8, 1);
    expect(Array.from(out.slice(0, 8))).toEqual([0x1d, 0x76, 0x30, 0x00, 1, 0, 1, 0]);
    expect(out[8]).toBe(0xaa);
    expect(out.length).toBe(9);
  });

  it("packRaster redondea el ancho a múltiplo de 8 (padding con ceros)", () => {
    const out = packRaster([1, 1, 1], 3, 1); // 3 px → 1 byte
    expect(out[4]).toBe(1);      // widthBytes = 1
    expect(out[8]).toBe(0b11100000); // 3 bits altos en 1
  });

  it("en node (sin canvas) elimina el marker del logo sin romper la impresión", async () => {
    const res = await printCustomerReceipt([CASHIER], {
      ...baseReceipt,
      businessName: "Master Burger's",
      showLogo: true,
      logoUrl: "https://cdn.example.com/logo.png",
    });
    expect(res.ok).toBe(1);
    const sent = send.mock.calls.map(([a]) => a.data as string).join("");
    expect(sent).not.toContain("LOGO");          // el marker no llega a la impresora
    expect(sent).toContain("Master Burger's");   // el resto del recibo sí
  });
});

describe("recibo :: split por comensal usa el precio inclusivo", () => {
  it("el subtotal por asiento toma el price (que ya incluye el priceAdd), sin duplicarlo", () => {
    const seats = splitItemsBySeat(
      // price ya incluye Papas Extra (135 + 30 = 165), como en producción.
      [{ name: "Boneless", quantity: 1, price: 165, seatNumber: 1, modifiers: [{ name: "Papas Extra", priceAdd: 30 }] }],
      2,
    );
    expect(seats[0]!.subtotal).toBe(165); // price inclusivo, no se re-suma el priceAdd
  });
});

describe("recibo :: la línea NO duplica el modificador (incidente TPV-048483)", () => {
  it("imprime price×qty (modificador ya incluido), no price + priceAdd", () => {
    const money = (n: number) =>
      n.toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2 });
    const out = buildCustomerReceipt({
      ...baseReceipt,
      // KFC: 85 base + 30 Papas Extra ya horneados en price = 115.
      items: [{ name: "KFC Pollo Burger", quantity: 1, price: 115, modifiers: [{ name: "Papas Extra", priceAdd: 30 }] }],
      subtotal: 115,
      total: 115,
    });
    expect(out).toContain(money(115));     // línea correcta = lo cobrado
    expect(out).not.toContain(money(145)); // 115 + 30 duplicado: el bug original
  });
});

describe("recibo :: modo compacto y número de orden", () => {
  const multi: ReceiptInput = {
    ...baseReceipt,
    orderNumber: "123",
    items: [
      { name: "Hamburguesa", quantity: 1, price: 100 },
      { name: "Refresco", quantity: 2, price: 25 },
    ],
    subtotal: 150,
    total: 150,
  };

  it("compactMode ahorra papel (menos saltos de línea que el normal)", () => {
    const normal = buildCustomerReceipt({ ...multi, compactMode: false });
    const compact = buildCustomerReceipt({ ...multi, compactMode: true });
    const nl = (s: string) => (s.match(/\n/g) || []).length;
    expect(nl(compact)).toBeLessThan(nl(normal));
  });

  it("showOrderNumber=false omite la línea 'Pedido:'", () => {
    const con = buildCustomerReceipt({ ...multi, showOrderNumber: true });
    const sin = buildCustomerReceipt({ ...multi, showOrderNumber: false });
    expect(con).toContain("Pedido:");
    expect(sin).not.toContain("Pedido:");
  });
});

describe("recibo :: WiFi y datos del cliente", () => {
  const withCust: ReceiptInput = {
    ...baseReceipt,
    customerName: "Juan Pérez",
    items: [{ name: "Café", quantity: 1, price: 50 }],
    subtotal: 50,
    total: 50,
  };

  it("showCustomerData=false omite la línea 'Cliente:'", () => {
    const con = buildCustomerReceipt({ ...withCust, showCustomerData: true });
    const sin = buildCustomerReceipt({ ...withCust, showCustomerData: false });
    expect(con).toContain("Cliente:");
    expect(sin).not.toContain("Cliente:");
  });

  it("showWifi imprime la red y la clave; apagado las omite", () => {
    const on = buildCustomerReceipt({ ...withCust, showWifi: true, wifiSsid: "MB_WiFi", wifiPassword: "clave123" });
    const off = buildCustomerReceipt({ ...withCust, showWifi: false, wifiSsid: "MB_WiFi", wifiPassword: "clave123" });
    expect(on).toContain("MB_WiFi");
    expect(on).toContain("clave123");
    expect(off).not.toContain("MB_WiFi");
  });
});

describe("recibo :: opciones POR LÍNEA (de-clutter del ticket)", () => {
  const money = (n: number) =>
    n.toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2 });
  const base: ReceiptInput = {
    ...baseReceipt,
    items: [{ name: "Hamburguesa", quantity: 1, price: 165, notes: "Sin cebolla", modifiers: [{ name: "Tocino", priceAdd: 30 }] }],
    subtotal: 165,
    total: 165,
  };

  it("showItemsPrice=false oculta los importes por línea pero conserva el TOTAL", () => {
    const conPrecio = buildCustomerReceipt({ ...base, showItemsPrice: true });
    const sinPrecio = buildCustomerReceipt({ ...base, showItemsPrice: false });
    expect(conPrecio).toContain("+" + money(30)); // modificador con su importe
    expect(sinPrecio).not.toContain("+" + money(30));
    expect(sinPrecio).toContain("TOTAL:"); // el total siempre se imprime
  });

  it("receiptShowNotes / showModifiers gatean notas y modificadores", () => {
    expect(buildCustomerReceipt({ ...base, showNotes: true })).toContain("Sin cebolla");
    expect(buildCustomerReceipt({ ...base, showNotes: false })).not.toContain("Sin cebolla");
    expect(buildCustomerReceipt({ ...base, showModifiers: false })).not.toContain("Tocino");
    expect(buildCustomerReceipt({ ...base, showModifiers: true })).toContain("Tocino");
  });

  it("showItemSeparator agrega una línea punteada extra entre productos", () => {
    const dos: ReceiptInput = {
      ...base,
      items: [
        { name: "Hamburguesa", quantity: 1, price: 165 },
        { name: "Refresco", quantity: 1, price: 35 },
      ],
      subtotal: 200,
      total: 200,
    };
    // Los separadores de SECCIÓN ya son punteados (estilo Loyverse), así que
    // contamos líneas de puntos: activar el separador suma una más (la que va
    // entre los dos productos).
    const dottedLines = (s: string) => (s.match(/\.{10,}/g) || []).length;
    const con = dottedLines(buildCustomerReceipt({ ...dos, showItemSeparator: true }));
    const sin = dottedLines(buildCustomerReceipt({ ...dos, showItemSeparator: false }));
    expect(con).toBeGreaterThan(sin);
  });
});

describe("recibo :: estilo Loyverse (cantidad aparte, CUENTA/RECIBO)", () => {
  const money = (n: number) =>
    n.toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2 });

  it("imprime la cantidad × precio unitario en un renglón aparte", () => {
    const out = buildCustomerReceipt({
      ...baseReceipt,
      items: [{ name: "Manzanas", quantity: 2, price: 15 }],
      subtotal: 30,
      total: 30,
    });
    expect(out).toContain("Manzanas");
    expect(out).toContain(`2 x ${money(15)}`); // renglón de cantidad × unitario
    expect(out).toContain(money(30));          // total de la línea
    expect(out).not.toContain("2x Manzanas");  // ya no usa el prefijo viejo
  });

  it("paid===false → título CUENTA y total 'Pendiente de cobro'", () => {
    const cuenta = buildCustomerReceipt({ ...baseReceipt, paid: false });
    expect(cuenta).toContain("CUENTA");
    expect(cuenta).toContain("Pendiente de cobro");
    expect(cuenta).not.toContain("TOTAL:");
  });

  it("paid===true (o sin dato) → título RECIBO y total TOTAL", () => {
    const recibo = buildCustomerReceipt({ ...baseReceipt, paid: true });
    expect(recibo).toContain("RECIBO");
    expect(recibo).toContain("TOTAL:");
    expect(recibo).not.toContain("Pendiente de cobro");
    // sin el flag se comporta como recibo pagado
    expect(buildCustomerReceipt(baseReceipt)).toContain("TOTAL:");
  });

  it("cuenta pendiente imprime los datos para transferencia al final", () => {
    const cuenta = buildCustomerReceipt({
      ...baseReceipt,
      paid: false,
      showTransferData: true,
      transferBank: "BBVA",
      transferAccountName: "Eduardo Colon",
      transferAccountNumber: "012345678901234567",
    });
    expect(cuenta).toContain("PAGA POR TRANSFERENCIA");
    expect(cuenta).toContain("Banco: BBVA");
    expect(cuenta).toContain("Titular: Eduardo Colon");
    expect(cuenta).toContain("012345678901234567");
    // Al final: después del total pendiente.
    expect(cuenta.indexOf("PAGA POR TRANSFERENCIA")).toBeGreaterThan(cuenta.indexOf("Pendiente de cobro"));
  });

  it("recibo PAGADO no imprime los datos de transferencia aunque estén configurados", () => {
    const recibo = buildCustomerReceipt({
      ...baseReceipt,
      paid: true,
      showTransferData: true,
      transferBank: "BBVA",
      transferAccountNumber: "012345678901234567",
    });
    expect(recibo).not.toContain("PAGA POR TRANSFERENCIA");
    expect(recibo).not.toContain("012345678901234567");
  });

  it("sin el toggle (o sin datos) la cuenta pendiente no imprime la sección", () => {
    const sinToggle = buildCustomerReceipt({
      ...baseReceipt, paid: false, transferBank: "BBVA", transferAccountNumber: "0123",
    });
    expect(sinToggle).not.toContain("PAGA POR TRANSFERENCIA");
    const sinDatos = buildCustomerReceipt({ ...baseReceipt, paid: false, showTransferData: true });
    expect(sinDatos).not.toContain("PAGA POR TRANSFERENCIA");
  });

  it("usa labels Empleado/TPV (no Cajero/Terminal)", () => {
    const out = buildCustomerReceipt({ ...baseReceipt, cashierName: "Ana", terminalName: "Caja 1" });
    expect(out).toContain("Empleado:");
    expect(out).toContain("TPV:");
    expect(out).not.toContain("Cajero:");
    expect(out).not.toContain("Terminal:");
  });

  it("emite el QR de lealtad sólo con showLoyaltyQr + loyaltyUrl", () => {
    const sin = buildCustomerReceipt(baseReceipt);
    expect(sin).not.toContain("Acumula puntos");
    const con = buildCustomerReceipt({
      ...baseReceipt,
      showLoyaltyQr: true,
      loyaltyUrl: "https://masterburguers.mrtpvrest.com",
    });
    expect(con).toContain("Acumula puntos");
    expect(con).toContain("masterburguers.mrtpvrest.com");
  });
});



describe("printKitchenTickets", () => {
  it("reports a visible failure when there is no configured kitchen printer", async () => {
    const result = await printKitchenTickets([], {
      orderNumber: "1001",
      orderType: "DINE_IN",
      tableNumber: "4",
      items: [{ name: "Taco", quantity: 2, price: 35 }],
    });

    expect(result.ok).toBe(0);
    expect(result.failed).toEqual([
      expect.objectContaining({
        name: "Impresoras",
        error: expect.stringContaining("No hay impresoras"),
      }),
    ]);
  });

  it("prints one ticket per assignment when groups share the same printer", async () => {
    const result = await printKitchenTickets(
      [{
        id: "printer-1",
        name: "Cocina",
        type: "KITCHEN",
        ip: "192.168.1.50",
        port: 9100,
        connectionType: "NETWORK",
        isActive: true,
        printerGroupIds: ["plancha", "freidora"],
        printerGroupRefs: [
          { id: "plancha", name: "Plancha" },
          { id: "freidora", name: "Freidora" },
        ],
      }],
      {
        orderNumber: "1002",
        orderType: "DINE_IN",
        tableNumber: "5",
        config: { separateByGroup: true },
        items: [
          { name: "Hamburguesa", quantity: 1, price: 90, printerGroupIds: ["plancha"] },
          { name: "Papas", quantity: 1, price: 45, printerGroupIds: ["freidora"] },
        ],
      },
    );

    expect(result).toEqual({ ok: 2, failed: [] });
    expect(connect).toHaveBeenCalledTimes(2);
    const payloads = send.mock.calls.map(([arg]) => arg.data as string);
    expect(payloads.some((payload) => payload.includes("PLANCHA") && payload.includes("Hamburguesa"))).toBe(true);
    expect(payloads.some((payload) => payload.includes("FREIDORA") && payload.includes("Papas"))).toBe(true);
    expect(payloads.every((payload) => !(payload.includes("Hamburguesa") && payload.includes("Papas")))).toBe(true);
  });

  it("modo per_item (sin grupos): imprime una comanda independiente por producto", async () => {
    const result = await printKitchenTickets(
      [{
        id: "k1", name: "Cocina", type: "KITCHEN", ip: "192.168.1.60", port: 9100,
        connectionType: "NETWORK", isActive: true,
      }],
      {
        orderNumber: "2001",
        orderType: "TAKEOUT",
        config: { kitchenPrintMode: "per_item" },
        items: [
          { name: "Hamburguesa", quantity: 1, price: 90 },
          { name: "Papas", quantity: 1, price: 45 },
        ],
      },
    );

    expect(result.ok).toBe(2);
    expect(connect).toHaveBeenCalledTimes(2);
    const payloads = send.mock.calls.map(([arg]) => arg.data as string);
    // Cada comanda trae UN solo producto (nunca los dos juntos).
    expect(payloads.some((p) => p.includes("Hamburguesa") && !p.includes("Papas"))).toBe(true);
    expect(payloads.some((p) => p.includes("Papas") && !p.includes("Hamburguesa"))).toBe(true);
  });

  it("modo per_item (con grupos): divide los items de una impresora en tickets separados", async () => {
    const result = await printKitchenTickets(
      [{
        id: "k1", name: "Cocina", type: "KITCHEN", ip: "192.168.1.61", port: 9100,
        connectionType: "NETWORK", isActive: true,
        printerGroupIds: ["cocina"],
        printerGroupRefs: [{ id: "cocina", name: "Cocina" }],
      }],
      {
        orderNumber: "2002",
        orderType: "DINE_IN",
        tableNumber: "3",
        config: { kitchenPrintMode: "per_item" },
        items: [
          { name: "Alitas", quantity: 1, price: 120, printerGroupIds: ["cocina"] },
          { name: "Boneless", quantity: 1, price: 110, printerGroupIds: ["cocina"] },
        ],
      },
    );

    expect(result.ok).toBe(1); // una sola impresora
    expect(connect).toHaveBeenCalledTimes(2); // dos tickets a esa impresora
    const payloads = send.mock.calls.map(([arg]) => arg.data as string);
    expect(payloads.every((p) => !(p.includes("Alitas") && p.includes("Boneless")))).toBe(true);
  });

  it("modo consolidado (default): un solo ticket con todos los productos", async () => {
    const result = await printKitchenTickets(
      [{
        id: "k1", name: "Cocina", type: "KITCHEN", ip: "192.168.1.62", port: 9100,
        connectionType: "NETWORK", isActive: true,
      }],
      {
        orderNumber: "2003",
        orderType: "TAKEOUT",
        items: [
          { name: "Hamburguesa", quantity: 1, price: 90 },
          { name: "Papas", quantity: 1, price: 45 },
        ],
      },
    );

    expect(result.ok).toBe(1);
    expect(connect).toHaveBeenCalledTimes(1);
    const payloads = send.mock.calls.map(([arg]) => arg.data as string);
    // Un único ticket que contiene AMBOS productos.
    expect(payloads.some((p) => p.includes("Hamburguesa") && p.includes("Papas"))).toBe(true);
  });
});

describe("explodeCombosForKitchen", () => {
  it("explota un combo en una línea por estación, etiquetada con el combo", () => {
    const out = explodeCombosForKitchen([
      {
        name: "Combo Alitas",
        quantity: 1,
        price: 199,
        printerGroupIds: ["cocina"],
        comboParts: [
          { name: "Alitas BBQ", quantity: 1, printerGroupIds: ["freidora"] },
          { name: "Papas Gajo", quantity: 1, printerGroupIds: ["cocina"] },
          { name: "Coca 600ml", quantity: 1, printerGroupIds: ["barra"] },
        ],
      },
    ]);
    expect(out).toHaveLength(3);
    expect(out.map((i) => i.name)).toEqual(["Alitas BBQ", "Papas Gajo", "Coca 600ml"]);
    expect(out.map((i) => i.printerGroupIds)).toEqual([["freidora"], ["cocina"], ["barra"]]);
    expect(out.every((i) => i.comboOf === "Combo Alitas")).toBe(true);
  });

  it("multiplica la cantidad del combo por la de cada parte", () => {
    const out = explodeCombosForKitchen([
      { name: "Combo x2", quantity: 2, price: 0, comboParts: [
        { name: "Alitas", quantity: 1, printerGroupIds: ["freidora"] },
      ] },
    ]);
    expect(out[0]?.quantity).toBe(2);
  });

  it("NO explota si alguna parte no tiene estación (fallback a una línea)", () => {
    const out = explodeCombosForKitchen([
      { name: "Combo", quantity: 1, price: 100, comboParts: [
        { name: "Alitas", quantity: 1, printerGroupIds: ["freidora"] },
        { name: "Refresco", quantity: 1, printerGroupIds: [] },
      ] },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]?.name).toBe("Combo");
  });

  it("deja intactos los productos sin comboParts", () => {
    const out = explodeCombosForKitchen([{ name: "Taco", quantity: 3, price: 35 }]);
    expect(out).toEqual([{ name: "Taco", quantity: 3, price: 35 }]);
  });

  it("rutea cada componente de un combo a su estación en la comanda", async () => {
    send.mockClear();
    connect.mockClear();
    const result = await printKitchenTickets(
      [{
        id: "printer-1",
        name: "Cocina",
        type: "KITCHEN",
        ip: "192.168.1.50",
        port: 9100,
        connectionType: "NETWORK",
        isActive: true,
        printerGroupIds: ["cocina", "freidora"],
        printerGroupRefs: [
          { id: "cocina", name: "Cocina" },
          { id: "freidora", name: "Freidora" },
        ],
      }],
      {
        orderNumber: "1003",
        orderType: "TAKEOUT",
        config: { separateByGroup: true },
        items: [{
          name: "Combo Alitas",
          quantity: 1,
          price: 199,
          printerGroupIds: ["cocina"],
          comboParts: [
            { name: "Alitas BBQ", quantity: 1, printerGroupIds: ["freidora"] },
            { name: "Papas Gajo", quantity: 1, printerGroupIds: ["cocina"] },
          ],
        }],
      },
    );
    expect(result.ok).toBe(2);
    const payloads = send.mock.calls.map(([arg]) => arg.data as string);
    expect(payloads.some((p) => p.includes("FREIDORA") && p.includes("Alitas BBQ") && p.includes("Combo: Combo Alitas"))).toBe(true);
    expect(payloads.some((p) => p.includes("COCINA") && p.includes("Papas Gajo"))).toBe(true);
    // El combo padre NO se imprime como línea de producto ("1x Combo Alitas").
    expect(payloads.every((p) => !/\dx Combo Alitas/.test(p))).toBe(true);
  });
});

describe("buildShiftCloseTicket", () => {
  const base: ShiftCloseTicketInput = {
    shiftId: "cmqbhk6a500001toitnnzzuq6",
    businessName: "Master Burger's",
    openedAt: "2026-06-12T22:16:13.000Z",
    closedAt: "2026-06-13T07:15:27.000Z",
    cashierName: "Eduardo",
    openingFloat: 1026,
    totalCash: 15305,
    totalCard: 505,
    totalTransfer: 2248.9,
    totalCourtesy: 210,
    totalExpenses: 1100,
    totalSales: 18268.9,
    ordersCount: 62,
    closingFloat: 13181,
    expectedCash: 15231,
    expenses: [
      { description: "Verduras", amount: 608 },
      { description: "Harina/jabon", amount: 116 },
    ],
  };

  it("imprime ventas por método, total y gastos línea por línea", () => {
    const t = buildShiftCloseTicket(base);
    expect(t).toContain("CORTE DE TURNO");
    expect(t).toContain("Master Burger's");
    expect(t).toContain("Efectivo:");
    expect(t).toContain("Transferencia:");
    expect(t).toContain("Verduras");      // gasto línea por línea
    expect(t).toContain("Harina/jabon");
    expect(t).toContain("Ordenes:");
  });

  it("muestra el DESFASE (faltante) en corte normal", () => {
    const t = buildShiftCloseTicket(base);
    expect(t).toContain("ESPERADO");
    expect(t).toContain("DESFASE");
    expect(t).toContain("FALTANTE"); // 13181 - 15231 < 0
  });

  it("oculta el desfase en corte ciego sin reveal", () => {
    const t = buildShiftCloseTicket({ ...base, blindClose: true, expectedCash: null });
    expect(t).toContain("CORTE CIEGO");
    expect(t).not.toContain("DESFASE");
    expect(t).not.toContain("ESPERADO");
    expect(t).toContain("Contado:"); // sí muestra lo contado
  });

  it("revela el desfase en corte ciego cuando reveal=true", () => {
    const t = buildShiftCloseTicket({ ...base, blindClose: true, reveal: true });
    expect(t).toContain("DESFASE");
    expect(t).toContain("ESPERADO");
    expect(t).not.toContain("CORTE CIEGO");
  });

  it("marca SOBRANTE cuando lo contado supera lo esperado", () => {
    const t = buildShiftCloseTicket({ ...base, closingFloat: 16000 });
    expect(t).toContain("SOBRANTE");
  });

  it("imprime las TRANSFERENCIAS al final, con folio, monto y total", () => {
    const t = buildShiftCloseTicket({
      ...base,
      transfers: [
        { orderNumber: 101, amount: 1500, paidAt: "2026-06-13T01:10:00.000Z" },
        { orderNumber: "108", amount: 748.9, paidAt: "2026-06-13T05:42:00.000Z" },
      ],
    });
    expect(t).toContain("TRANSFERENCIAS");
    expect(t).toContain("#101");
    expect(t).toContain("#108");
    expect(t).toContain("TOTAL TRANSFER:");
    expect(t).toContain("$2,248.90"); // suma de las líneas
    // Al FINAL: después del arqueo, no dentro de las ventas por método.
    expect(t.indexOf("TRANSFERENCIAS")).toBeGreaterThan(t.indexOf("ARQUEO DE EFECTIVO"));
  });

  it("sin transferencias NO imprime la sección de detalle", () => {
    const t = buildShiftCloseTicket({ ...base, transfers: [] });
    expect(t).not.toContain("TOTAL TRANSFER:");
    // El renglón de ventas por método sigue saliendo.
    expect(t).toContain("Transferencia:");
  });

  it("una transferencia sin folio sale como 'Pedido' (no '#null')", () => {
    const t = buildShiftCloseTicket({
      ...base,
      transfers: [{ orderNumber: null, amount: 300, paidAt: null }],
    });
    expect(t).toContain("Pedido");
    expect(t).not.toContain("#null");
  });
});

describe("Bluetooth Android routing", () => {
  const bluetooth: PrinterRecord = { ...CASHIER, id: "bt", name: "Caja Bluetooth", ip: null, connectionType: "BLUETOOTH", bluetoothAddress: "AA:BB:CC:DD:EE:FF" };
  it("sends receipts over Bluetooth without attempting TCP", async () => {
    const result = await printCustomerReceipt([bluetooth], baseReceipt);
    expect(result).toEqual({ ok: 1, failed: [] });
    expect(sendRawBluetooth).toHaveBeenCalledWith(bluetooth.bluetoothAddress, expect.any(Uint8Array));
    expect(connect).not.toHaveBeenCalled();
  });
  it("sends a Bluetooth test ticket without USB or an IP", async () => {
    await printTestTicket({ ip: "", connectionType: "BLUETOOTH", bluetoothAddress: bluetooth.bluetoothAddress }, "CASHIER");
    expect(sendRawBluetooth).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });
  it("routes kitchen items by printer group over Bluetooth", async () => {
    const result = await printKitchenTickets([{ ...bluetooth, type: "KITCHEN", printerGroupIds: ["g1"] }], {
      orderNumber: "1", orderType: "DINE_IN", tableNumber: "1",
      items: [{ name: "Taco", quantity: 1, price: 25, printerGroupIds: ["g1"] }],
    });
    expect(result.ok).toBe(1);
    expect(sendRawBluetooth).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });
  it("preserves separate tickets for assigned kitchen groups", async () => {
    const result = await printKitchenTickets([{ ...bluetooth, type: "KITCHEN", printerGroupIds: ["g1"], printerGroupRefs: [{ id: "g1", name: "Cocina" }] }], {
      orderNumber: "1", orderType: "DINE_IN", tableNumber: "1",
      config: { separateByGroup: true },
      items: [{ name: "Taco", quantity: 1, price: 25, printerGroupIds: ["g1"] }],
    });
    expect(result.ok).toBe(1);
    expect(sendRawBluetooth).toHaveBeenCalledTimes(1);
  });
  it("does not send to inactive Bluetooth printers", async () => {
    const result = await printCustomerReceipt([{ ...bluetooth, isActive: false }], baseReceipt);
    expect(result.ok).toBe(0);
    expect(sendRawBluetooth).not.toHaveBeenCalled();
  });
  it("reports an unavailable Bluetooth printer while still sending to working TCP printers", async () => {
    sendRawBluetooth.mockRejectedValueOnce(new Error("Enciende Bluetooth"));
    const result = await printCustomerReceipt([bluetooth, CASHIER], baseReceipt);
    expect(result.ok).toBe(1);
    expect(result.failed).toEqual([{ name: "Caja Bluetooth", error: "Enciende Bluetooth" }]);
    expect(sendRawBluetooth).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe("Bluetooth printers paired to another tablet", () => {
  const btKitchen: PrinterRecord = {
    ...CASHIER, id: "bt-k", name: "Cocina BT", type: "KITCHEN", ip: null,
    connectionType: "BLUETOOTH", bluetoothAddress: "AA:BB:CC:DD:EE:01",
  };
  const lanKitchen: PrinterRecord = { ...CASHIER, id: "lan-k", name: "Cocina LAN", type: "KITCHEN" };
  const kitchenInput = {
    orderNumber: "7", orderType: "DINE_IN", tableNumber: "2",
    items: [{ name: "Taco", quantity: 1, price: 25 }],
  };

  it("skips them and keeps printing to reachable printers", async () => {
    isBluetoothPrinterUsableHere.mockResolvedValue(false);
    const result = await printKitchenTickets([btKitchen, lanKitchen], kitchenInput);
    expect(result).toEqual({ ok: 1, failed: [] });
    expect(sendRawBluetooth).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("explains that the only matching printer belongs to another tablet", async () => {
    isBluetoothPrinterUsableHere.mockResolvedValue(false);
    const result = await printKitchenTickets([btKitchen], kitchenInput);
    expect(result.ok).toBe(0);
    expect(result.failed[0]!.error).toMatch(/Cocina BT.*otra tablet/);
    expect(sendRawBluetooth).not.toHaveBeenCalled();
  });

  it("does not route group items to them", async () => {
    isBluetoothPrinterUsableHere.mockResolvedValue(false);
    const result = await printKitchenTickets(
      [{ ...btKitchen, printerGroupIds: ["g1"] }, { ...lanKitchen, printerGroupIds: ["g1"] }],
      { ...kitchenInput, items: [{ name: "Taco", quantity: 1, price: 25, printerGroupIds: ["g1"] }] },
    );
    expect(result.ok).toBe(1);
    expect(sendRawBluetooth).not.toHaveBeenCalled();
  });

  it("canPrintKitchenHere reflects whether this tablet reaches a kitchen printer", async () => {
    isBluetoothPrinterUsableHere.mockResolvedValue(false);
    await expect(canPrintKitchenHere([btKitchen])).resolves.toBe(false);
    await expect(canPrintKitchenHere([btKitchen, lanKitchen])).resolves.toBe(true);
    await expect(canPrintKitchenHere([CASHIER])).resolves.toBe(false);
    isBluetoothPrinterUsableHere.mockResolvedValue(true);
    await expect(canPrintKitchenHere([btKitchen])).resolves.toBe(true);
  });

  it("explains when the printer assigned to a group is inactive instead of blaming KITCHEN/BAR role", async () => {
    const inactiveGrill: PrinterRecord = {
      ...CASHIER, id: "g-off", name: "Cocina", type: "GRILL", ip: "192.168.1.84",
      isActive: false, printerGroupIds: ["g-cocina"],
    };
    const result = await printKitchenTickets([inactiveGrill], {
      orderNumber: "8", orderType: "DINE_IN", tableNumber: "3",
      items: [{ name: "Taco", quantity: 2, price: 35, printerGroupIds: ["g-cocina"] }],
    });
    expect(result.ok).toBe(0);
    expect(result.failed).toEqual([{
      name: "Cocina",
      error: "Cocina: impresora desactivada — actívala en Impresoras → Dispositivos",
    }]);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("recibo :: propina", () => {
  const withTip = { ...baseReceipt, items: [{ name: "Platillo", quantity: 2, price: 116 }], subtotal: 232, tip: 20, total: 252 };

  it("se imprime, va dentro del TOTAL y no causa IVA", () => {
    const out = buildCustomerReceipt(withTip);
    expect(amountAfter(out, "Propina:")).toBe(20);
    expect(amountAfter(out, "TOTAL:")).toBe(252);
    expect(amountAfter(out, "Subtotal:")).toBe(200);
    expect(amountAfter(out, "IVA (16% incl.):")).toBe(32);
  });

  it("por comensal reparte propina y descuento en vez de repetirlos enteros", async () => {
    send.mockClear();
    const printer = { id: "p1", name: "Caja", type: "CASHIER", connectionType: "NETWORK", ip: "192.168.1.50", port: 9100, isActive: true } as unknown as PrinterRecord;
    const res = await printSplitReceipts([printer], { ...withTip, discount: 32, total: 220 }, 2);
    expect(res.tickets).toBe(2);
    const totals = send.mock.calls
      .map(([arg]: any[]) => Buffer.from(arg.data, arg.encoding === "base64" ? "base64" : "latin1").toString("latin1"))
      .filter((txt: string) => txt.includes("TOTAL:"))
      .map((txt: string) => amountAfter(txt, "TOTAL:"));
    expect(totals).toEqual([110, 110]);
  });
});

describe("recibo :: cuenta dividida por asiento", () => {
  it("cada asiento recibe lo suyo, su método y el monto que pagó", async () => {
    send.mockClear();
    const printer = { id: "p1", name: "Caja", type: "CASHIER", connectionType: "NETWORK", ip: "192.168.1.50", port: 9100, isActive: true } as unknown as PrinterRecord;
    const items = [{ name: "Taco", quantity: 1, price: 100, seatNumber: 1 }, { name: "Pizza", quantity: 1, price: 200, seatNumber: 3 }];
    await printSplitReceipts([printer], { ...baseReceipt, items, subtotal: 300, total: 270, discount: 30 }, 2,
      { seats: [1, 3], amounts: [90, 180], methods: ["CASH", "CARD"] });
    const tickets = send.mock.calls
      .map(([arg]: any[]) => Buffer.from(arg.data, arg.encoding === "base64" ? "base64" : "latin1").toString("latin1"))
      .filter((txt: string) => txt.includes("TOTAL:"));
    expect(tickets).toHaveLength(2);
    expect(amountAfter(tickets[0]!, "TOTAL:")).toBe(90);
    expect(tickets[0]).toMatch(/Taco/i);
    expect(amountAfter(tickets[1]!, "TOTAL:")).toBe(180);
    expect(tickets[1]).toMatch(/Pizza/i);
    expect(tickets[1]).toMatch(/Asiento 3/i);
  });
});
