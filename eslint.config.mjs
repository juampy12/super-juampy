import js from "@eslint/js";
import tseslint from "typescript-eslint";
import nextPlugin from "@next/eslint-plugin-next";
import reactHooks from "eslint-plugin-react-hooks";

/**
 * Flat config único (ESLint v9).
 * - Ignora .next, node_modules, build outputs, etc.
 * - Reglas base JS + TypeScript (type-checked)
 * - Plugin Next activado con un set no invasivo
 * - Override para rutas API (apagamos no-explicit-any por ahora)
 */
export default [
  // Ignores GLOBALES: en flat config solo son globales si el objeto no tiene
  // otras claves (antes estaban junto a `files` y no se aplicaban, así que se
  // analizaba el build de .next/). Incluye lo que tenía el viejo .eslintignore,
  // que ESLint 9 ya no lee.
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      "dist/**",
      "out/**",
      "coverage/**",
      "build/**",
      "tsconfig.tsbuildinfo",
      ".health/**",
      "**/.backup-*/**",
      "public/sw.js",
      "*.config.{js,mjs,cjs,mts,ts}",
    ],
  },
  {
    files: ["**/*.{js,jsx,ts,tsx}"],
  },

  // Plugin de React Hooks registrado (sin activar reglas nuevas) para que los
  // comentarios `eslint-disable ... react-hooks/exhaustive-deps` que ya hay en
  // el código se resuelvan en vez de dar "Definition for rule ... not found".
  {
    plugins: {
      "react-hooks": reactHooks,
    },
  },

  // Recomendadas de JS
  js.configs.recommended,

  // Recomendadas de TS con type-check
  ...tseslint.configs.recommendedTypeChecked,

  // Plugin de Next
  {
    plugins: {
      "@next/next": nextPlugin,
    },
    rules: {
      // Ajustes “amigables”
      "@next/next/no-img-element": "off",
      "@next/next/no-html-link-for-pages": "off",
    },
  },

  // Override temporal para API: bajamos ruido de "any" mientras tipamos luego
  {
    files: ["app/api/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },

  // Opciones de parser para reglas type-aware
  {
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
];
