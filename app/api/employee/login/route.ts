import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { signSession } from "@/lib/jwt";
import { isBlocked, recordFailure, resetFailures } from "@/lib/rateLimiter";
import { getEmployeeAccess } from "@/lib/employeeAccess";

function getIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ??
    req.headers.get("x-real-ip") ??
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  try {
    const ip = getIp(req);

    if (isBlocked(ip)) {
      return NextResponse.json(
        { error: "Demasiados intentos fallidos. Intentá en 15 minutos." },
        { status: 429 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const code = String(body.code ?? "").trim();
    const pin = String(body.pin ?? "").trim();

    if (!code || !pin) {
      return NextResponse.json({ error: "Falta code o pin" }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin.rpc("verify_employee_pin", {
      p_code: code,
      p_pin: pin,
    });

    if (error) {
      console.error("Error en verify_employee_pin:", error);
      return NextResponse.json({ error: "Error al procesar la operación" }, { status: 500 });
    }

    const emp = Array.isArray(data) ? data[0] : null;

    if (!emp?.employee_id) {
      const { blocked } = recordFailure(ip);
      if (blocked) {
        return NextResponse.json(
          { error: "Demasiados intentos fallidos. Intentá en 15 minutos." },
          { status: 429 }
        );
      }
      return NextResponse.json({ error: "Código o PIN incorrecto" }, { status: 401 });
    }

    resetFailures(ip);

    // Fase 7B: no se entra con un empleado desactivado ni con una caja o
    // sucursal desactivada (PIN correcto, pero no puede operar).
    const access = await getEmployeeAccess(emp.employee_id, { fresh: true });
    if (access.status === "unknown") {
      return NextResponse.json({ error: "No se pudieron verificar los permisos vigentes" }, { status: 503 });
    }
    if (access.status === "denied") {
      return NextResponse.json({ error: access.reason, inactive: true }, { status: 403 });
    }

    const token = await signSession({
      employee_id: emp.employee_id,
      role: access.role,
      store_id: access.store_id,
      register_id: access.register_id,
    });

    const response = NextResponse.json({
      employee: {
        id: emp.employee_id,
        name: emp.name,
        role: access.role,
        store_id: access.store_id,
        register_id: access.register_id,
      },
    });

    response.cookies.set("sj_pos_auth", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      maxAge: 60 * 60 * 24, // 24 horas: cubre turno mañana + tarde en la misma caja
      path: "/",
    });

    return response;
  } catch {
    return NextResponse.json({ error: "Error inesperado" }, { status: 500 });
  }
}
