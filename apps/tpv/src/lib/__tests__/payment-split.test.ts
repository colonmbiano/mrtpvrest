import { billSuggestions, groupTenders, splitByWeight, splitEqual, typeAmount } from "@/lib/payment-split";
import { parseTipSuggestions } from "@/lib/tip-suggestions";

const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe("dividir la cuenta", () => {
  it("la suma siempre da el total exacto", () => {
    for (const total of [0.05, 100, 1045, 99.99, 1201.75]) {
      for (let n = 1; n <= 20; n += 1) {
        expect(sum(splitEqual(total, n))).toBe(total);
        expect(sum(splitByWeight(total, Array.from({ length: n }, (_, i) => i + 0.37)))).toBe(total);
      }
    }
  });
  it("sin consumos registrados reparte igual", () => {
    expect(splitByWeight(100, [0, 0])).toEqual([50, 50]);
  });
  it("junta los pagos del mismo método sin arrastrar decimales", () => {
    expect(groupTenders([{ method: "CASH", amount: 0.1 }, { method: "CARD", amount: 5 }, { method: "CASH", amount: 0.2 }]))
      .toEqual([{ method: "CASH", amount: 0.3 }, { method: "CARD", amount: 5 }]);
  });
});

it("sugiere billetes mayores al total", () => {
  expect(billSuggestions(1045)).toEqual([1050, 1100, 1200, 1500]);
  expect(billSuggestions(47)).toEqual([50, 100, 200, 500]);
  expect(billSuggestions(100)).toEqual([150, 200, 500, 1000]);
});

it("teclear un monto acepta máximo dos decimales y un punto", () => {
  const type = (keys: string) => [...keys].reduce((e, k) => typeAmount(e, k === "<" ? "back" : k), "");
  expect(type("12.345")).toBe("12.34");
  expect(type("1..5")).toBe("1.5");
  expect(type(".5")).toBe("0.5");
  expect(type("007")).toBe("7");
  expect(type("120<")).toBe("12");
  expect(type("123456789")).toBe("1234567");
});

it("propinas sugeridas: lista, texto o las de siempre", () => {
  expect(parseTipSuggestions([5, "8", 90, -1])).toEqual([5, 8]);
  expect(parseTipSuggestions("[12,18]")).toEqual([12, 18]);
  expect(parseTipSuggestions("x")).toEqual([10, 15, 20]);
  expect(parseTipSuggestions(undefined)).toEqual([10, 15, 20]);
});
