// Fase 4 — validaciones de importes compartidas.

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Un precio positivo que con 2 decimales queda en 0,00 (ej. 0,004) no se
 * acepta: terminaría guardado como "sin precio" sin que nadie lo decida.
 * El 0 escrito a propósito sigue permitido donde ya lo era (productos sin precio).
 */
export function priceRoundsToZero(n: number): boolean {
  return Number.isFinite(n) && n > 0 && roundMoney(n) === 0;
}

export const PRICE_TOO_SMALL_MSG = "El precio es demasiado chico: con 2 decimales queda en $0,00. Revisalo.";
