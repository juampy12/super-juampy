"use client";

import { useState } from "react";
import { setPosEmployee, markOfflineSession } from "@/lib/posSession";
import { isMobileViewport } from "@/lib/useIsMobile";
import { saveOfflineCredential, verifyOfflineCredential, setPendingReauth, persistPendingReauth, isOfflineLoginLocked } from "@/lib/offlineAuth";
import toast from "react-hot-toast";

export default function PosLoginPage() {
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      let res: Response;
      try {
        res = await fetch("/api/employee/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, pin }),
          signal: AbortSignal.timeout(8000),
        });
      } catch {
        // El fetch falló por red (sin conexión o timeout), no por credenciales
        // inválidas — intentar el login offline de emergencia contra las
        // credenciales guardadas en esta máquina.
        if (isOfflineLoginLocked(code)) {
          toast.error("Demasiados intentos. Esperá 15 minutos e intentá de nuevo.");
          return;
        }
        const employee = await verifyOfflineCredential(code, pin);
        if (!employee) {
          toast.error("Sin conexión: solo puede entrar el último cajero que usó esta caja");
          return;
        }
        setPosEmployee(employee);
        markOfflineSession();
        setPendingReauth(code, pin);
        // window.location.href de abajo hace una navegación DURA: reinstancia
        // todos los módulos JS y pierde pendingReauth (variable en memoria) de
        // inmediato. Hay que esperar a que el respaldo cifrado quede escrito
        // ANTES de navegar, o la sesión offline queda sin forma de reautenticar
        // en silencio al volver la conexión.
        await persistPendingReauth(code, pin);
        toast("Modo sin conexión: las ventas se guardan en esta caja y se envían al volver internet", {
          duration: 6000,
        });
        window.location.href = "/ventas";
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json?.error || "Codigo o PIN incorrecto"); return; }
      setPosEmployee(json.employee);
      await saveOfflineCredential(code, pin, json.employee);
      // Supervisor en mobile: el POS no es su pantalla de trabajo — arranca en su panel de inicio.
      const isSupervisorOnMobile = json.employee?.role === "supervisor" && isMobileViewport();
      window.location.href = isSupervisorOnMobile ? "/inicio" : "/ventas";
    } finally {
      setLoading(false);
    }
  }

  const disabled = loading || !code || !pin;
  return (
    <div className="sj-login">
      <header className="sj-login-top">
        <img src="/logo-header.png" alt="Super Juampy" width={114} height={76} />
      </header>

      <div className="sj-login-body">
        <div className="sj-panel sj-login-card">
          <h1 className="sj-h1" style={{ fontSize: 22 }}>Ingreso de caja</h1>
          <p className="mt-1 mb-5 text-sm text-[#5B6470]">Ingresá tu código de empleado y tu PIN.</p>

          <form onSubmit={handleLogin} className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              Código de empleado
              <input
                value={code}
                onChange={e => setCode(e.target.value)}
                autoFocus
                inputMode="numeric"
                autoComplete="username"
                placeholder="Ej: 201"
                className="sj-login-input"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-sm font-medium">
              PIN
              <input
                value={pin}
                onChange={e => setPin(e.target.value)}
                type="password"
                inputMode="numeric"
                autoComplete="current-password"
                placeholder="••••"
                className="sj-login-input"
                style={{ letterSpacing: "6px", fontSize: 20 }}
              />
            </label>

            <button type="submit" disabled={disabled} className="sj-btn sj-btn-prim sj-login-btn">
              {loading ? "Ingresando…" : "Entrar"}
            </button>
          </form>
        </div>
        <p className="mt-4 text-center text-xs text-[#5B6470]">Sin conexión también podés entrar si ya ingresaste antes en esta caja.</p>
      </div>
    </div>
  );
}
