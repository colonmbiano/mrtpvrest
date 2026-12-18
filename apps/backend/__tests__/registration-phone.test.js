const { registrationPhone } = require('../src/lib/registration-phone');

describe('registrationPhone', () => {
  test('número mexicano de 10 dígitos recibe +52', () => {
    expect(registrationPhone('722 123 4567')).toBe('+527221234567');
    expect(registrationPhone('7221234567')).toBe('+527221234567');
  });

  test('quita el 1 móvil viejo de México', () => {
    expect(registrationPhone('5217221234567')).toBe('+527221234567');
    expect(registrationPhone('+52 1 722 123 4567')).toBe('+527221234567');
  });

  test('acepta lada 52 sin +', () => {
    expect(registrationPhone('52 722 123 4567')).toBe('+527221234567');
  });

  test('internacional con +', () => {
    expect(registrationPhone('+1 (415) 555-0100')).toBe('+14155550100');
  });

  test('vacío o ausente es null (opcional)', () => {
    expect(registrationPhone(undefined)).toBeNull();
    expect(registrationPhone(null)).toBeNull();
    expect(registrationPhone('   ')).toBeNull();
  });

  test('basura es inválida', () => {
    expect(registrationPhone('12345')).toBe(false);
    expect(registrationPhone('abc')).toBe(false);
    expect(registrationPhone('+12')).toBe(false);
  });
});

describe('auth.routes', () => {
  test('todos sus require locales existen (antes faltaba registration-phone)', () => {
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(path.join(__dirname, '../src/routes/auth.routes.js'), 'utf8');
    const locals = [...src.matchAll(/require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    expect(locals.length).toBeGreaterThan(0);
    for (const rel of locals) {
      expect(() => require.resolve(path.join(__dirname, '../src/routes', rel))).not.toThrow();
    }
  });
});
