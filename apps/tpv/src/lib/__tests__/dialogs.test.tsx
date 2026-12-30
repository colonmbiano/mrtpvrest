/**
 * @jest-environment jsdom
 */
import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, screen } from "@testing-library/react";
import { confirmDialog, requestControlText, textDialog } from "../dialogs";

// Envuelta en un objeto para que el await no espere la respuesta del usuario.
const start = async <T,>(fn: () => Promise<T>) => {
  let promise!: Promise<T>;
  await act(async () => { promise = fn(); });
  return { promise };
};
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

describe("ventanas propias (sustituyen a confirm y prompt)", () => {
  it("el motivo exige 5 letras, sale encima de todo y regresa sin espacios", async () => {
    const { promise } = await start(() => requestControlText("Motivo de la corrección del pago:"));
    const dialog = screen.getByRole("dialog", { name: "Motivo de la corrección del pago" });
    expect(Number((dialog.parentElement as HTMLElement).style.zIndex)).toBeGreaterThanOrEqual(250);
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
    await act(async () => {
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Pago en efectivo real  " } });
    });
    await click("Continuar");
    await expect(promise).resolves.toBe("Pago en efectivo real");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("cancelar o Escape regresan null", async () => {
    const first = await start(() => requestControlText("Motivo:"));
    await click("Cancelar");
    await expect(first.promise).resolves.toBeNull();
    const second = await start(() => textDialog({ title: "Nombre", initial: "Terraza" }));
    expect(screen.getByRole("textbox")).toHaveValue("Terraza");
    await act(async () => { fireEvent.keyDown(window, { key: "Escape" }); });
    await expect(second.promise).resolves.toBeNull();
    expect(document.body.dataset.modalOpen).toBeUndefined();
  });

  it("confirmar regresa true; el botón Atrás de Android regresa false", async () => {
    const yes = await start(() => confirmDialog({ title: "¿Vaciar?", confirmLabel: "Vaciar" }));
    await click("Vaciar");
    await expect(yes.promise).resolves.toBe(true);
    const no = await start(() => confirmDialog({ title: "¿Vaciar?" }));
    expect(document.body.dataset.modalOpen).toBe("true");
    await act(async () => { window.dispatchEvent(new CustomEvent("hardware-back")); });
    await expect(no.promise).resolves.toBe(false);
  });

  it("Tailwind genera las clases que viven en src/lib", () => {
    const content = fs.readFileSync(path.resolve(__dirname, "../../../tailwind.config.ts"), "utf8");
    expect(content).toContain("./src/lib/**/*.{js,ts,jsx,tsx,mdx}");
  });
});
