import { test, expect, type Page } from '@playwright/test';
import { injectTPVDevice, enterPIN } from '../../../tests/e2e/helpers';

/**
 * TPV E2E Test: DINE_IN Rounds & Combined Payment.
 * 
 * This test covers the full lifecycle of a restaurant order:
 * 1. Login with PIN.
 * 2. Starting a Dine-In order.
 * 3. Selecting a free table.
 * 4. Adding a first round of items and sending to kitchen.
 * 5. Verifying history visibility (previous rounds).
 * 6. Adding a second round.
 * 7. Processing combined payment for all rounds.
 */

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? '';
const EMPLOYEE_PIN = process.env.EMPLOYEE_PIN ?? '1228';

test.describe('TPV Operational Flows', () => {

  /**
   * Helper to handle the initial setup redirect if it appears.
   */
  async function handleInitialSetup(page: Page) {
    const setupTitle = page.getByRole('heading', { name: 'Configuración Inicial' });
    if (await setupTitle.isVisible()) {
      console.log('Detected Initial Setup screen. Configuring...');
      await page.getByLabel('Correo Electrónico').fill(ADMIN_EMAIL);
      await page.getByLabel('Contraseña').fill(ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'Continuar' }).click();
      
      await expect(page.getByRole('heading', { name: 'Seleccionar Sucursal' })).toBeVisible({ timeout: 15000 });
      await page.locator('select').selectOption({ index: 0 });
      await page.getByRole('button', { name: 'Continuar' }).click();
      
      await expect(page.getByText('¿Qué será este dispositivo?')).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: /Caja Principal/ }).click();
      await page.getByRole('button', { name: /Vincular como/ }).click();
      
      await expect(page).toHaveURL(/\/locked/, { timeout: 20000 });
    }
  }

  test.beforeEach(async ({ page }) => {
    // Inject the TPV device linking configuration to skip setup wizard
    await injectTPVDevice(page);

    // Navigate to Lock Screen
    await page.goto('/locked');
    
    // Check for Setup Redirect
    if (page.url().includes('/setup')) {
      await handleInitialSetup(page);
    }

    // Ensure we are on the PIN screen
    if (!page.url().includes('/locked')) {
        await page.goto('/locked');
    }

    // Enter PIN and log in using standard E2E helper
    await enterPIN(page, EMPLOYEE_PIN);

    // Handle Workspace Selection if present
    const workspaceButton = page.getByRole('button', { name: /Seleccionar/i });
    if (await workspaceButton.isVisible()) {
      await workspaceButton.click();
    }
  });

  test('Dine-In: Multiple Rounds and Combined Payment', async ({ page }) => {
    // 1. Inicio → Comer aquí
    await page.getByRole('button', { name: /Comer aquí/i }).click();

    // 2. Primera mesa libre
    const tables = page.getByRole('dialog', { name: /Elige mesa/i });
    const table = tables.getByRole('button', { name: /^Mesa/i }).first();
    await expect(table).toBeVisible();
    const tableName = (await table.innerText()).split('\n')[0]!.trim();
    await table.click();

    // 3. La mesa entra directo al catálogo; las personas se cambian en el ticket.
    await expect(page).toHaveURL(/\/menu/);

    async function addProduct(name: string) {
      await page.getByLabel('Buscar producto').fill(name);
      await page.locator('.product-card').filter({ hasText: name }).first().click();
      const add = page.getByRole('button', { name: 'Agregar', exact: true });
      // Los productos sin opciones entran directo, sin abrir ventana.
      if (await add.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)) await add.click();
    }

    // 4. Ronda 1 → cocina: la caja regresa a inicio
    await addProduct('Burger de Res Clásica');
    await addProduct('Taco Pastor');
    await page.getByRole('button', { name: 'Enviar a cocina' }).click();
    await expect(page).toHaveURL(/\/order-type/);

    // 5. Reabrir la cuenta: la ronda 1 aparece como enviada
    await page.getByRole('button', { name: new RegExp(`^Editar cuenta de ${tableName}`) }).first().click();
    await expect(page.getByText('Ya enviado a cocina')).toBeVisible();
    await expect(page.getByText('Por enviar')).not.toBeVisible();

    // 6. Ronda 2
    await addProduct('Taco Bisteck');
    await expect(page.getByText('Por enviar')).toBeVisible();

    // 7. Cobrar todo junto, en efectivo exacto
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    const payment = page.getByRole('dialog');
    await payment.getByRole('button', { name: 'Exacto', exact: true }).click();
    await payment.getByRole('button', { name: /^Cobrar \$/ }).click();
    await expect(page).toHaveURL(/\/order-type/);
    await expect(page.getByRole('button', { name: new RegExp(`^Editar cuenta de ${tableName}`) })).toHaveCount(0);
  });

});
