/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{js,jsx,ts,tsx}"],
  theme: {
    // `pos`: desde aquí la caja usa dos columnas. Una tablet de 8" acostada mide
    // 961 px: con el corte en 1024 recibía el diseño de teléfono. Va aparte de
    // `lg` para no mover el panel /admin.
    screens: { sm: "640px", md: "768px", pos: "900px", lg: "1024px", xl: "1280px", "2xl": "1536px" },
    extend: {
      fontFamily: { sans: ["Inter Variable", "system-ui", "sans-serif"], mono: ["DM Mono", "monospace"] },
      colors: {
        // Acento de MRTPV Retail: NARANJA (coincide con el logo). Antes era verde
        // (#3c7d5d…). Escala naranja de Tailwind. Los verdes de ÉXITO/stock viven
        // en otros tokens (--ok), no aquí, así que "disponible" sigue verde.
        // 50–200 y 700 cambian con el tema oscuro; 600 lleva texto blanco encima
        // y necesita 4.5:1, por eso es más oscuro que el naranja del logo.
        brand: {
          50: "rgb(var(--b50) / <alpha-value>)", 100: "rgb(var(--b100) / <alpha-value>)", 200: "rgb(var(--b200) / <alpha-value>)",
          500: "rgb(var(--b500) / <alpha-value>)", 600: "#c2410c", 700: "rgb(var(--b700) / <alpha-value>)", 800: "#9a3412",
        },
        ink: { 900: "var(--ink-900)", 700: "var(--ink-700)", 500: "var(--ink-500)", 400: "var(--ink-400)" },
        line: "var(--line)",
        surf: "var(--app)",
        card: "var(--card)",
        titlebar: "var(--titlebar)",
      },
    },
  },
  plugins: [],
};
