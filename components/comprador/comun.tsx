"use client";
import { useMemo } from "react";
import { etiquetaUnidad, numero, pesos, type Variacion } from "@/lib/calculos";
import { useApp } from "@/lib/cliente/store";
import type { Precio, Producto, Proveedor, ResumenJornada } from "@/lib/tipos";
import { textoCantidad, textoRepartoWhatsApp } from "@/lib/lista";
import { nombreSucursal } from "@/lib/sucursales";
import { EtiquetaSucursal } from "../Sucursal";
import { BotonWhatsApp, IndicadorVariacion, cx, fechaCorta } from "../ui";

export const SIN_PRECIOS: Precio[] = [];
export const SIN_PROVEEDORES: Proveedor[] = [];
export const SIN_PRODUCTOS: Producto[] = [];

export function useNombresProveedor() {
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  return useMemo(() => new Map(proveedores.map((p) => [p.id, p.nombre])), [proveedores]);
}

export function textoPrecioRegistro(r: Precio) {
  return `${pesos(r.precio_neto)}${r.unidad ? ` por ${etiquetaUnidad(r.unidad, 1)}` : ""}${r.unidades_por_bulto ? ` x${numero(r.unidades_por_bulto)}` : ""}`;
}

export function TarjetaNumero({ titulo, valor, color = "gris", chico }: { titulo: string; valor: React.ReactNode; color?: "rojo" | "azul" | "verde" | "gris" | "ambar"; chico?: boolean }) {
  const c = {
    rojo: "border-red-200 bg-red-50 text-rojo",
    azul: "border-blue-200 bg-blue-50 text-azul",
    verde: "border-green-200 bg-green-50 text-green-800",
    gris: "border-gray-200 bg-white text-gray-900",
    ambar: "border-amber-200 bg-amber-50 text-amber-900",
  }[color];
  return (
    <div className={cx("rounded-2xl border-2 p-3", c)}>
      <div className="text-sm font-bold uppercase tracking-wide opacity-80">{titulo}</div>
      <div className={cx("font-extrabold leading-tight", chico ? "text-xl" : "text-3xl")}>{valor}</div>
    </div>
  );
}

export function VistaResumen({ r, jornadaId, enCurso }: { r: ResumenJornada; jornadaId?: string; enCurso?: boolean }) {
  const ahorro = r.diferencia_total < 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <TarjetaNumero titulo={enCurso ? "Gastado hasta ahora" : "Total invertido"} valor={pesos(r.total)} color="azul" />
        <TarjetaNumero titulo="Compras" valor={r.productos.length} />
        <TarjetaNumero titulo="▲ Subieron (mismo mayorista)" valor={r.aumentaron} color="rojo" chico />
        <TarjetaNumero titulo="▼ Bajaron (mismo mayorista)" valor={r.bajaron} color="verde" chico />
      </div>
      {r.productos.some((p) => p.diferencia_comparable != null) && (
        <div className={cx("rounded-2xl border-2 p-4 text-lg font-semibold", ahorro ? "border-green-300 bg-green-50 text-green-900" : r.diferencia_total > 0 ? "border-red-300 bg-red-50 text-red-900" : "border-gray-200 bg-white")}>
          {r.diferencia_total === 0
            ? "= Pagaste lo mismo que la vez anterior por los productos comparables."
            : ahorro
              ? `▼ Pagaste ${pesos(Math.abs(r.diferencia_total))} MENOS que con los precios anteriores (mismas cantidades).`
              : `▲ Pagaste ${pesos(r.diferencia_total)} MÁS que con los precios anteriores (mismas cantidades).`}
        </div>
      )}
      {r.reparto && r.reparto.length > 0 && !enCurso && <Reparto r={r} />}
      {r.por_proveedor.length > 0 && (
        <div>
          <h3 className="mb-2 text-lg font-bold">Por mayorista</h3>
          <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
            {r.por_proveedor.map((p) => (
              <li key={p.proveedor_id} className="flex items-center justify-between px-4 py-3">
                <span className="font-semibold">
                  {p.nombre} <span className="text-sm text-gray-500">({p.compras})</span>
                </span>
                <span className="text-lg font-bold">{pesos(p.total)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.productos.length > 0 && (
        <div>
          <h3 className="mb-2 text-lg font-bold">Productos comprados</h3>
          <ul className="flex flex-col gap-2">
            {r.productos.map((p, i) => (
              <li key={i} className="rounded-2xl border-2 border-gray-200 bg-white p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="font-bold leading-tight">
                    {p.sucursal !== undefined && <EtiquetaSucursal sucursal={p.sucursal ?? null} className="mr-1 align-middle" />}
                    {p.nombre}
                  </div>
                  <div className="text-right font-bold">{pesos(p.importe_total)}</div>
                </div>
                <div className="text-sm text-gray-600">
                  {numero(p.cantidad)} {etiquetaUnidad(p.unidad, p.cantidad)} · {pesos(p.precio_neto)} c/u · {p.proveedor}
                </div>
                <div className="mt-1">
                  <IndicadorVariacion
                    compacto
                    textoNuevo="Primera compra en este mayorista"
                    v={{ tendencia: p.tendencia, no_comparable: p.no_comparable, pct: p.variacion_pct, diferencia: null, base: null, anterior: p.precio_anterior != null || p.no_comparable ? ({} as Precio) : null, valor_anterior: p.precio_anterior, valor_actual: p.precio_neto } as Variacion}
                  />
                  {p.diferencia_comparable != null && p.diferencia_comparable !== 0 && (
                    <span className="ml-2 text-sm text-gray-600">
                      {p.diferencia_comparable > 0 ? "+" : "−"}
                      {pesos(Math.abs(p.diferencia_comparable))} en total
                    </span>
                  )}
                  {p.mejor_otro && p.mejor_otro.diferencia_pct != null && Math.abs(p.mejor_otro.diferencia_pct) >= 0.5 && (
                    <span className={cx("mt-1 block text-sm", p.mejor_otro.diferencia_pct > 0 ? "text-sube" : "text-baja")}>
                      {p.mejor_otro.diferencia_pct > 0
                        ? `En ${p.mejor_otro.proveedor} estaba ${numero(p.mejor_otro.diferencia_pct, 1)}% más barato`
                        : `${numero(-p.mejor_otro.diferencia_pct, 1)}% más barato que ${p.mejor_otro.proveedor}`}{" "}
                      ({p.mejor_otro.tipo === "consulta" ? "consultado" : "pagado"} {fechaCorta(p.mejor_otro.fecha)})
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {r.pendientes.length > 0 && (
        <div className="rounded-2xl border-2 border-amber-200 bg-amber-50 p-4">
          <div className="font-bold text-amber-900">Quedaron pendientes ({r.pendientes.length})</div>
          <div className="text-amber-900">{r.pendientes.join(" · ")}</div>
        </div>
      )}
      {r.sin_stock.length > 0 && (
        <div className="rounded-2xl border-2 border-gray-300 bg-gray-50 p-4">
          <div className="font-bold">Sin disponibilidad ({r.sin_stock.length})</div>
          <div>{r.sin_stock.join(" · ")}</div>
        </div>
      )}
      {jornadaId && !enCurso && (
        <a href={`/api/exportar?tipo=jornada&id=${jornadaId}`} className="block rounded-2xl border-2 border-azul bg-white px-4 py-3 text-center text-lg font-bold text-azul">
          ⬇ Descargar resumen (Excel / CSV)
        </a>
      )}
      <p className="text-center text-sm text-gray-500">Resumen del {fechaCorta(r.fecha)}</p>
    </div>
  );
}

/** Qué va a cada sucursal y cuánto se gastó para cada una (para repartir la mercadería). */
export function Reparto({ r }: { r: ResumenJornada }) {
  const reparto = r.reparto ?? [];
  return (
    <div>
      <h3 className="mb-2 text-lg font-bold">Qué va a cada sucursal</h3>
      <div className="flex flex-col gap-3">
        {reparto.map((x) => (
          <details key={x.sucursal ?? "sin"} className="rounded-2xl border-2 border-gray-200 bg-white p-3" open={reparto.length <= 2}>
            <summary className="flex cursor-pointer items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-lg font-bold">
                <EtiquetaSucursal sucursal={x.sucursal} /> {nombreSucursal(x.sucursal)}
              </span>
              <span className="text-lg font-extrabold">{pesos(x.total)}</span>
            </summary>
            <ul className="mt-2 flex flex-col gap-1 text-base">
              {x.productos.map((p, i) => (
                <li key={i}>
                  • <b>{textoCantidad(p.cantidad, p.unidad, p.unidades_por_bulto)}</b> {p.nombre} <span className="text-sm text-gray-500">({p.proveedor})</span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>
      <BotonWhatsApp texto={textoRepartoWhatsApp(reparto, new Date(r.fecha))} etiqueta="Mandar el reparto por WhatsApp" className="mt-3 w-full" />
    </div>
  );
}

/** Gráfico simple de evolución de precios (SVG, sin librerías). */
export function GraficoPrecios({ puntos, etiqueta }: { puntos: { fecha: string; valor: number; proveedor: string }[]; etiqueta: string }) {
  if (puntos.length < 2) return null;
  const ordenados = [...puntos].sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  const W = 340;
  const H = 170;
  const P = { l: 8, r: 8, t: 22, b: 26 };
  const xs = ordenados.map((p) => new Date(p.fecha).getTime());
  const ys = ordenados.map((p) => p.valor);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys);
  const pad = (yMax - yMin) * 0.15 || yMax * 0.1 || 1;
  const y0 = yMin - pad;
  const y1 = yMax + pad;
  const px = (t: number) => P.l + ((t - x0) / (x1 - x0 || 1)) * (W - P.l - P.r);
  const py = (v: number) => P.t + (1 - (v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const d = ordenados.map((p, i) => `${i ? "L" : "M"}${px(xs[i]).toFixed(1)},${py(p.valor).toFixed(1)}`).join(" ");
  const iMax = ys.indexOf(yMax);
  const iMin = ys.indexOf(yMin);
  const ancla = (i: number) => (px(xs[i]) < 60 ? "start" : px(xs[i]) > W - 60 ? "end" : "middle");
  return (
    <figure className="rounded-2xl border-2 border-gray-200 bg-white p-3">
      <figcaption className="mb-1 text-sm font-bold text-gray-600">{etiqueta}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Evolución de precio: de ${pesos(ys[0])} a ${pesos(ys[ys.length - 1])}`}>
        <line x1={P.l} x2={W - P.r} y1={H - P.b} y2={H - P.b} stroke="#e5e7eb" />
        <path d={d} fill="none" stroke="#1A5FA8" strokeWidth={3} strokeLinejoin="round" />
        {ordenados.map((p, i) => (
          <circle key={i} cx={px(xs[i])} cy={py(p.valor)} r={4.5} fill={i === ordenados.length - 1 ? "#CC2020" : "#1A5FA8"} />
        ))}
        <text x={px(xs[iMax])} y={py(yMax) - 8} fontSize={12} textAnchor={ancla(iMax)} fill="#b91c1c" fontWeight={700}>
          {pesos(yMax)}
        </text>
        {iMin !== iMax && (
          <text x={px(xs[iMin])} y={py(yMin) + 18} fontSize={12} textAnchor={ancla(iMin)} fill="#15803d" fontWeight={700}>
            {pesos(yMin)}
          </text>
        )}
        <text x={P.l} y={H - 6} fontSize={11} fill="#6b7280">
          {fechaCorta(ordenados[0].fecha)}
        </text>
        <text x={W - P.r} y={H - 6} fontSize={11} fill="#6b7280" textAnchor="end">
          {fechaCorta(ordenados[ordenados.length - 1].fecha)}
        </text>
      </svg>
    </figure>
  );
}
