"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

// Fase 2.2b — Aviso en el POS cuando la caja no está abierta. NO bloquea la venta:
// las ventas sin turno se pueden hacer y quedan marcadas como "fuera de turno"
// en el control de caja. Sin conexión no consulta nada (no interfiere con el
// circuito offline) y ante cualquier error no muestra el aviso.

const REFRESH_MS = 60_000;

export default function CashShiftBanner({ registerId, isOnline }: { registerId?: string | null; isOnline: boolean }) {
  const [closed, setClosed] = useState(false);

  const check = useCallback(async () => {
    if (!isOnline || !registerId) {
      setClosed(false);
      return;
    }
    try {
      const res = await fetch(`/api/cash-shifts?view=status&register_id=${encodeURIComponent(registerId)}`, { cache: "no-store" });
      if (!res.ok) {
        setClosed(false);
        return;
      }
      const j = (await res.json()) as { open?: boolean };
      setClosed(j.open === false);
    } catch {
      setClosed(false);
    }
  }, [isOnline, registerId]);

  useEffect(() => {
    void check();
    const t = window.setInterval(() => void check(), REFRESH_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [check]);

  if (!closed) return null;
  return (
    <div role="status" data-testid="cash-closed-banner" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <span>
        <b>La caja no está abierta.</b> Podés seguir vendiendo, pero las ventas quedan fuera de turno hasta que abras la caja con el fondo.
      </span>
      <Link href="/caja" className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white">Abrir caja</Link>
    </div>
  );
}
