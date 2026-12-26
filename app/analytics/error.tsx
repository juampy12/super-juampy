"use client";
import { useEffect } from "react";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Analítica /analytics  error", error);
  }, [error]);

  return (
    <div className="sj-panel mx-auto my-6 max-w-[900px] p-6">
      <h2 className="sj-h1" style={{ fontSize: 20 }}>No se pudo mostrar el panel de analítica</h2>
      <p className="mt-2 text-sm text-[#5B6470]">Probá de nuevo. Si vuelve a pasar, avisá al supervisor con este detalle:</p>
      <p className="mt-2 rounded-md bg-[#FCE8EE] px-3 py-2 text-sm text-[#9F1239]">{error.message}</p>
      {error.stack && (
        <details className="mt-3 text-xs text-[#5B6470]">
          <summary className="cursor-pointer">Detalle técnico</summary>
          <pre className="mt-2 whitespace-pre-wrap rounded-md bg-[#F3F4F6] p-3">{error.stack}</pre>
        </details>
      )}
      <button type="button" onClick={() => reset()} className="sj-btn sj-btn-prim mt-4">Reintentar</button>
    </div>
  );
}
