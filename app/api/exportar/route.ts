import { exigirRol, respuestaError } from "@/lib/server/auth";
import { preciosEnRango, productosYProveedores, todasLasConsultas, todosLosPrecios } from "@/lib/server/datos";
import { db } from "@/lib/server/supabase";
import { armarCsv, fechaAR } from "@/lib/csv";
import { nombreSucursal } from "@/lib/sucursales";
import type { ResumenJornada } from "@/lib/tipos";

function archivo(nombre: string, contenido: string) {
  return new Response(contenido, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${nombre}"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function GET(req: Request) {
  try {
    await exigirRol("comprador");
    const u = new URL(req.url);
    const tipo = u.searchParams.get("tipo");

    if (tipo === "jornada") {
      const id = u.searchParams.get("id");
      const j = await db().from("compras_jornadas").select("id,iniciada_at,finalizada_at,resumen").eq("id", id ?? "").maybeSingle();
      if (!j.data?.resumen) return Response.json({ error: "Jornada sin resumen" }, { status: 404 });
      const r = j.data.resumen as ResumenJornada;
      const filas: unknown[][] = r.productos.map((p) => [
        p.nombre, p.sucursal === undefined ? "" : nombreSucursal(p.sucursal), p.proveedor, p.cantidad, p.unidad ?? "", p.precio_neto, p.importe_total,
        p.precio_anterior, p.variacion_pct, p.diferencia_comparable,
        p.tendencia === "sube" ? "Aumentó" : p.tendencia === "baja" ? "Bajó" : p.tendencia === "igual" ? "Igual" : "Primera compra",
      ]);
      filas.push([]);
      filas.push(["TOTAL INVERTIDO", "", "", "", "", "", r.total]);
      for (const x of r.por_sucursal ?? []) filas.push(["Total sucursal " + nombreSucursal(x.sucursal), "", "", "", "", "", x.total]);
      for (const p of r.por_proveedor) filas.push(["Total " + p.nombre, "", "", "", "", "", p.total]);
      filas.push(["Diferencia vs. precios anteriores", "", "", "", "", "", r.diferencia_total]);
      const fecha = new Date(j.data.iniciada_at).toISOString().slice(0, 10);
      return archivo(
        `jornada-${fecha}.csv`,
        armarCsv(["Producto", "Sucursal", "Proveedor", "Cantidad", "Unidad", "Precio neto", "Importe", "Precio anterior", "Variación %", "Diferencia $", "Tendencia"], filas),
      );
    }

    // historial de compras (todo, o un rango)
    const desde = u.searchParams.get("desde");
    const hasta = u.searchParams.get("hasta");
    const compras = desde && hasta ? await preciosEnRango(desde, hasta, u.searchParams.get("proveedor")) : await todosLosPrecios();
    const consultas = await todasLasConsultas(desde, hasta);
    const precios = [...compras, ...consultas].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
    const { productos, proveedores } = await productosYProveedores();
    const prod = new Map(productos.map((p) => [p.id, p]));
    const prov = new Map(proveedores.map((p) => [p.id, p.nombre]));
    const filas = precios.map((r) => {
      const p = prod.get(r.producto_id);
      const consulta = r.tipo === "consulta";
      return [
        fechaAR(r.fecha), consulta ? "Precio consultado" : "Compra", consulta || r.sucursal === undefined ? "" : nombreSucursal(r.sucursal), p?.nombre ?? "", p?.marca ?? "", p?.presentacion ?? "", prov.get(r.proveedor_id) ?? "",
        consulta ? "" : r.cantidad, r.unidad ?? "", r.unidades_por_bulto, r.precio_unidad_compra, r.descuento_pct, r.precio_neto,
        r.costo_unitario, consulta ? "" : r.importe_total, r.anulado ? "ANULADO" : "",
      ];
    });
    return archivo(
      `historial-compras-${new Date().toISOString().slice(0, 10)}.csv`,
      armarCsv(
        ["Fecha", "Tipo", "Sucursal", "Producto", "Marca", "Presentación", "Proveedor", "Cantidad", "Unidad", "Unid. por bulto", "Precio lista", "Desc. %", "Precio neto", "Costo unitario", "Importe", "Estado"],
        filas,
      ),
    );
  } catch (e) {
    return respuestaError(e);
  }
}
