"use client";
import { useEffect, useMemo, useState } from "react";
import { calcularVariacion, etiquetaUnidad, nombreCompleto, numero, pesos, precioAnterior, uuid } from "@/lib/calculos";
import { avisar, encolar, useApp } from "@/lib/cliente/store";
import type { Precio, Proveedor } from "@/lib/tipos";
import { Boton, Hoja, IndicadorVariacion, Selector, Vacio, cx, fechaCorta, fechaHora } from "../ui";
import { SIN_PRECIOS, SIN_PRODUCTOS, SIN_PROVEEDORES, TarjetaNumero, textoPrecioRegistro } from "./comun";

type Periodo = "hoy" | "semana" | "mes" | "personalizado";

function rango(p: Periodo, desde: string, hasta: string): [Date, Date] {
  const ahora = new Date();
  const inicioHoy = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  const manana = new Date(inicioHoy.getTime() + 86400000);
  if (p === "hoy") return [inicioHoy, manana];
  if (p === "semana") return [new Date(inicioHoy.getTime() - 6 * 86400000), manana];
  if (p === "mes") return [new Date(ahora.getFullYear(), ahora.getMonth(), 1), manana];
  const d = desde ? new Date(desde + "T00:00:00") : new Date(inicioHoy.getTime() - 29 * 86400000);
  const h = hasta ? new Date(new Date(hasta + "T00:00:00").getTime() + 86400000) : manana;
  return [d, h];
}

export function Proveedores() {
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const locales = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const online = useApp((e) => e.online);
  const [periodo, setPeriodo] = useState<Periodo>("mes");
  const [desde, setDesde] = useState("");
  const [hasta, setHasta] = useState("");
  const [respuesta, setRespuesta] = useState<{ k: string; precios: Precio[] } | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [nuevo, setNuevo] = useState(false);

  const [d, h] = rango(periodo, desde, hasta);
  const dIso = d.toISOString();
  const hIso = h.toISOString();

  useEffect(() => {
    if (!online) return;
    let vivo = true;
    fetch(`/api/historial?desde=${encodeURIComponent(dIso)}&hasta=${encodeURIComponent(hIso)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => vivo && j && setRespuesta({ k: dIso + hIso, precios: j.precios }))
      .catch(() => {});
    return () => {
      vivo = false;
    };
  }, [dIso, hIso, online]);

  const servidor = respuesta?.k === dIso + hIso ? respuesta.precios : null;
  const enPeriodo = useMemo(() => {
    const m = new Map<string, Precio>();
    for (const p of servidor ?? []) m.set(p.id, p);
    for (const p of locales) if (p.fecha >= dIso && p.fecha < hIso) m.set(p.id, p);
    return [...m.values()].filter((p) => !p.anulado);
  }, [servidor, locales, dIso, hIso]);

  const totales = useMemo(() => {
    const t = new Map<string, { total: number; compras: number; ultima: string }>();
    for (const p of enPeriodo) {
      const a = t.get(p.proveedor_id) ?? { total: 0, compras: 0, ultima: "" };
      a.total += p.importe_total;
      a.compras += 1;
      if (p.fecha > a.ultima) a.ultima = p.fecha;
      t.set(p.proveedor_id, a);
    }
    return t;
  }, [enPeriodo]);
  const totalGeneral = [...totales.values()].reduce((s, x) => s + x.total, 0);
  const ultimaCompra = (id: string) => locales.find((p) => p.proveedor_id === id && !p.anulado)?.fecha;
  const ordenados = [...proveedores].sort((a, b) => (totales.get(b.id)?.total ?? 0) - (totales.get(a.id)?.total ?? 0) || a.nombre.localeCompare(b.nombre));

  return (
    <div className="flex flex-col gap-3">
      <Selector
        valor={periodo}
        onCambio={(v) => setPeriodo(v as Periodo)}
        columnas={4}
        opciones={[
          { valor: "hoy", texto: "Hoy" },
          { valor: "semana", texto: "7 días" },
          { valor: "mes", texto: "Este mes" },
          { valor: "personalizado", texto: "Fechas" },
        ]}
      />
      {periodo === "personalizado" && (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm font-bold text-gray-600">
            Desde
            <input type="date" className="campo !text-lg" value={desde} onChange={(e) => setDesde(e.target.value)} />
          </label>
          <label className="text-sm font-bold text-gray-600">
            Hasta
            <input type="date" className="campo !text-lg" value={hasta} onChange={(e) => setHasta(e.target.value)} />
          </label>
        </div>
      )}
      <TarjetaNumero titulo={`Gastado ${periodo === "hoy" ? "hoy" : periodo === "semana" ? "en 7 días" : periodo === "mes" ? "este mes" : "en el período"}`} valor={pesos(totalGeneral)} color="azul" />
      {!online && <p className="text-sm text-amber-800">Sin internet: se muestran solo las compras guardadas en este celular.</p>}

      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold">Proveedores</h2>
        <Boton color="azul" onClick={() => setNuevo(true)}>
          + Nuevo
        </Boton>
      </div>
      {proveedores.length === 0 ? (
        <Vacio>Todavía no cargaste mayoristas. Se crean al registrar una compra o con «+ Nuevo».</Vacio>
      ) : (
        <ul className="flex flex-col gap-2">
          {ordenados.map((p) => {
            const t = totales.get(p.id);
            return (
              <li key={p.id}>
                <button onClick={() => setAbierto(p.id)} className="flex w-full items-center justify-between rounded-2xl border-2 border-gray-200 bg-white px-4 py-3 text-left active:bg-gray-50">
                  <span>
                    <span className="block text-lg font-bold">{p.nombre}</span>
                    <span className="text-sm text-gray-600">
                      {t ? `${t.compras} compras en el período` : "Sin compras en el período"}
                      {ultimaCompra(p.id) ? ` · última ${fechaCorta(ultimaCompra(p.id))}` : ""}
                    </span>
                  </span>
                  <span className="text-xl font-extrabold">{pesos(t?.total ?? 0)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {nuevo && <EditarProveedor onCerrar={() => setNuevo(false)} />}
      {abierto && proveedores.find((p) => p.id === abierto) && (
        <FichaProveedor proveedor={proveedores.find((p) => p.id === abierto)!} enPeriodo={enPeriodo.filter((p) => p.proveedor_id === abierto)} onCerrar={() => setAbierto(null)} />
      )}
    </div>
  );
}

function EditarProveedor({ proveedor, onCerrar }: { proveedor?: Proveedor; onCerrar: () => void }) {
  const [nombre, setNombre] = useState(proveedor?.nombre ?? "");
  const [tel, setTel] = useState(proveedor?.telefono ?? "");
  const [notas, setNotas] = useState(proveedor?.notas ?? "");
  const proveedores = useApp((e) => e.datos?.proveedores ?? SIN_PROVEEDORES);
  const repetido = proveedores.some((p) => p.id !== proveedor?.id && p.nombre.trim().toLowerCase() === nombre.trim().toLowerCase());
  return (
    <Hoja
      abierta
      onCerrar={onCerrar}
      titulo={proveedor ? "Editar proveedor" : "Nuevo proveedor"}
      pie={
        <Boton
          color="verde"
          grande
          className="w-full"
          disabled={!nombre.trim() || repetido}
          onClick={() => {
            encolar({ tipo: "proveedor.upsert", datos: { id: proveedor?.id ?? uuid(), nombre: nombre.trim(), telefono: tel.trim() || null, notas: notas.trim() || null } });
            avisar("Proveedor guardado", "ok");
            onCerrar();
          }}
        >
          GUARDAR
        </Boton>
      }
    >
      <div className="flex flex-col gap-3">
        <input className="campo" placeholder="Nombre del mayorista" value={nombre} onChange={(e) => setNombre(e.target.value)} autoFocus />
        {repetido && <p className="font-semibold text-rojo">Ya existe un proveedor con ese nombre.</p>}
        <input className="campo" placeholder="Teléfono (opcional)" inputMode="tel" value={tel} onChange={(e) => setTel(e.target.value)} />
        <textarea className="campo" placeholder="Notas (opcional)" value={notas} onChange={(e) => setNotas(e.target.value)} />
      </div>
    </Hoja>
  );
}

function FichaProveedor({ proveedor, enPeriodo, onCerrar }: { proveedor: Proveedor; enPeriodo: Precio[]; onCerrar: () => void }) {
  const precios = useApp((e) => e.datos?.precios ?? SIN_PRECIOS);
  const productos = useApp((e) => e.datos?.productos ?? SIN_PRODUCTOS);
  const [editando, setEditando] = useState(false);
  const delProv = precios.filter((p) => p.proveedor_id === proveedor.id && !p.anulado);
  const nombre = (id: string) => {
    const p = productos.find((x) => x.id === id);
    return p ? nombreCompleto(p) : "Producto";
  };

  // último precio de cada producto en este proveedor, comparado con el anterior en este mismo proveedor
  const porProducto = useMemo(() => {
    const vistos = new Map<string, Precio>();
    for (const p of delProv) if (!vistos.has(p.producto_id)) vistos.set(p.producto_id, p);
    return [...vistos.values()].map((p) => {
      const ant = precioAnterior(delProv, p.producto_id, p);
      return { p, v: calcularVariacion(p, ant && ant.id !== p.id ? ant : null) };
    });
  }, [delProv]);

  const grupos = {
    sube: porProducto.filter((x) => x.v.tendencia === "sube"),
    baja: porProducto.filter((x) => x.v.tendencia === "baja"),
    igual: porProducto.filter((x) => x.v.tendencia === "igual"),
  };
  const total = enPeriodo.reduce((s, p) => s + p.importe_total, 0);
  const totalHistorico = delProv.reduce((s, p) => s + p.importe_total, 0);

  return (
    <Hoja abierta onCerrar={onCerrar} titulo={proveedor.nombre}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2">
          <TarjetaNumero titulo="En el período" valor={pesos(total)} color="azul" chico />
          <TarjetaNumero titulo="Total registrado" valor={pesos(totalHistorico)} chico />
          <TarjetaNumero titulo="Última compra" valor={delProv[0] ? fechaCorta(delProv[0].fecha) : "—"} chico />
          <TarjetaNumero titulo="Productos" valor={porProducto.length} chico />
        </div>
        {proveedor.telefono && (
          <a href={`tel:${proveedor.telefono}`} className="rounded-2xl border-2 border-gray-200 bg-white px-4 py-3 text-lg font-bold text-azul">
            📞 {proveedor.telefono}
          </a>
        )}
        {proveedor.notas && <p className="rounded-2xl bg-gray-100 p-3">{proveedor.notas}</p>}
        <Boton color="blanco" onClick={() => setEditando(true)}>
          ✎ Editar datos
        </Boton>

        <div className="grid grid-cols-3 gap-2">
          <TarjetaNumero titulo="▲ Subieron" valor={grupos.sube.length} color="rojo" chico />
          <TarjetaNumero titulo="▼ Bajaron" valor={grupos.baja.length} color="verde" chico />
          <TarjetaNumero titulo="= Igual" valor={grupos.igual.length} chico />
        </div>

        <section>
          <h3 className="mb-2 text-lg font-bold">Últimos precios en {proveedor.nombre}</h3>
          {porProducto.length === 0 ? (
            <Vacio>Sin compras registradas.</Vacio>
          ) : (
            <ul className="flex flex-col gap-2">
              {porProducto.map(({ p, v }) => (
                <li key={p.id} className="rounded-2xl border-2 border-gray-200 bg-white p-3">
                  <div className="flex justify-between gap-2">
                    <span className="font-bold leading-tight">{nombre(p.producto_id)}</span>
                    <span className="whitespace-nowrap font-extrabold">{textoPrecioRegistro(p)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-600">
                    <span>{fechaCorta(p.fecha)}</span>
                    <IndicadorVariacion v={v} compacto />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-lg font-bold">Historial de compras</h3>
          <ul className="divide-y divide-gray-200 rounded-2xl border-2 border-gray-200 bg-white">
            {delProv.slice(0, 150).map((p) => (
              <li key={p.id} className={cx("flex justify-between gap-2 px-3 py-2 text-base")}>
                <span>
                  <span className="block font-semibold leading-tight">{nombre(p.producto_id)}</span>
                  <span className="text-sm text-gray-500">
                    {fechaHora(p.fecha)} · {numero(p.cantidad)} {etiquetaUnidad(p.unidad, p.cantidad)}
                  </span>
                </span>
                <span className="whitespace-nowrap font-bold">{pesos(p.importe_total)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
      {editando && <EditarProveedor proveedor={proveedor} onCerrar={() => setEditando(false)} />}
    </Hoja>
  );
}
