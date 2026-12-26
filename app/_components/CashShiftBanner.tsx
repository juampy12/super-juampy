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
  const [open, setOpen] = useState(false);

  const check = useCallback(async () => {
    if (!isOnline || !registerId) {
      setClosed(false);
      setOpen(false);
      return;
    }
    try {
      const res = await fetch(`/api/cash-shifts?view=status&register_id=${encodeURIComponent(registerId)}`, { cache: "no-store" });
      if (!res.ok) {
        setClosed(false);
        setOpen(false);
        return;
      }
      const j = (await res.json()) as { open?: boolean };
      setClosed(j.open === false);
      setOpen(j.open === true);
    } catch {
      setClosed(false);
      setOpen(false);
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

  // Fase 5: estado de la caja siempre visible en la barra del POS.
  if (open) return <span className="sj-chip sj-chip-ok" data-testid="cash-open-chip">Caja abierta</span>;
  if (!closed) return null;
  return (
    <div role="status" data-testid="cash-closed-banner" className="flex flex-wrap items-center gap-2 rounded-md bg-[#FFF1D6] py-1 pl-3 pr-1 text-sm text-[#8A5300]">
      <span>
        <b>La caja no está abierta.</b> Podés seguir vendiendo, pero las ventas quedan fuera de turno hasta que abras la caja con el fondo.
      </span>
      <Link href="/caja" className="sj-btn h-7 border-[#8A5300] bg-[#8A5300] px-3 text-white" style={{ minHeight: 0 }}>Abrir caja</Link>
    </div>
  );
}
