/**
 * @jest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, screen } from "@testing-library/react";
import { requestControlText } from "../request-control-text";

describe("requestControlText", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders above stacked modals with explicit zIndex and returns trimmed text", async () => {
    let promise!: Promise<string | null>;
    await act(async () => {
      promise = requestControlText("Motivo de la corrección del pago:");
    });

    const dialog = screen.getByRole("dialog");
    const overlay = dialog.parentElement as HTMLElement;
    expect(Number(overlay.style.zIndex)).toBeGreaterThanOrEqual(250);

    const textarea = screen.getByRole("textbox");
    const submit = screen.getByRole("button", { name: "Continuar" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      fireEvent.change(textarea, { target: { value: "  Pago en efectivo real  " } });
    });
    expect((submit as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fireEvent.submit(dialog);
    });

    await expect(promise).resolves.toBe("Pago en efectivo real");
  });

  it("resolves null when cancelled", async () => {
    let promise!: Promise<string | null>;
    await act(async () => {
      promise = requestControlText("Motivo:");
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    });

    await expect(promise).resolves.toBeNull();
  });

  it("keeps ./src/lib in Tailwind content globs so lib TSX classes are generated", () => {
    const cfgPath = path.resolve(__dirname, "../../../tailwind.config.ts");
    const content = fs.readFileSync(cfgPath, "utf8");
    expect(content).toContain("./src/lib/**/*.{js,ts,jsx,tsx,mdx}");
  });
});
