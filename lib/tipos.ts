// Tipos compartidos entre cliente y servidor.

export type Rol = "dueno" | "comprador";

export type Sucursal = "san_martin" | "alberdi";

export type EstadoItem = "pendiente" | "parcial" | "comprado" | "sin_stock";

export interface Producto {
  id: string;
  nombre: string;
  marca: string | null;
  presentacion: string | null;
  unidad_compra: string | null;
  unidades_por_bulto: number | null;
  veces_pedido: number;
  ultimo_pedido_at: string | null;
}

export interface Proveedor {
  id: string;
  nombre: string;
  telefono: string | null;
  notas: string | null;
  activo: boolean;
}

export interface Item {
  id: string;
  producto_id: string | null;
  nombre: string;
  marca: string | null;
  presentacion: string | null;
  unidad: string | null;
  cantidad: number;
  cantidad_comprada: number;
  observaciones: string | null;
  estado: EstadoItem;
  agregado_por: Rol | null;
  orden: number;
  /** Para qué sucursal es (null = renglones viejos, sin asignar). */
  sucursal: Sucursal | null;
  /** Unidades que trae cada caja/bulto/fardo pedido ("2 cajas de 12"). null = no se dijo. */
  unidades_por_bulto: number | null;
  /** Quién lo anotó (Toro, Daya, Dani, Juampy). null en renglones viejos. */
  anotado_por?: string | null;
  /** Quién hizo el último cambio. */
  cambiado_por?: string | null;
  created_at: string;
  updated_at: string;
  /** Solo en cliente: cambios sin sincronizar */
  _local?: boolean;
}

export interface Precio {
  id: string;
  producto_id: string;
  proveedor_id: string;
  item_id: string | null;
  jornada_id: string | null;
  fecha: string;
  cantidad: number;
  unidad: string | null;
  unidades_por_bulto: number | null;
  precio_unidad_compra: number;
  descuento_pct: number;
  precio_neto: number;
  importe_total: number;
  costo_unitario: number | null;
  anulado: boolean;
  /** Cuánto descontó de la lista, en la unidad del renglón (null = registros viejos: igual a cantidad). */
  cantidad_lista?: number | null;
  /** "consulta" = precio preguntado sin comprar: no suma gastos ni toca la lista. */
  tipo?: "compra" | "consulta";
  notas?: string | null;
  /** Sucursal a la que va esta compra (la del renglón de la lista). */
  sucursal?: Sucursal | null;
  /** Misma compra repartida entre las dos sucursales: todas sus partes comparten grupo. */
  grupo_id?: string | null;
}

export interface Jornada {
  id: string;
  iniciada_at: string;
  finalizada_at: string | null;
  resumen: ResumenJornada | null;
}

export interface ResumenProductoJornada {
  producto_id: string;
  nombre: string;
  proveedor: string;
  cantidad: number;
  unidad: string | null;
  precio_neto: number;
  importe_total: number;
  precio_anterior: number | null;
  variacion_pct: number | null;
  diferencia_comparable: number | null;
  /** Variación contra la compra anterior en el MISMO proveedor. */
  tendencia: "sube" | "baja" | "igual" | "nuevo";
  /** Había compra anterior en ese mayorista pero no se puede comparar (contenido desconocido u otra presentación). */
  no_comparable?: boolean;
  /** Sucursal a la que va (null = sin asignar). */
  sucursal?: Sucursal | null;
  /** Mejor precio conocido en OTRO proveedor (pagado o consultado), si es comparable. */
  mejor_otro?: { proveedor: string; valor: number; fecha: string; tipo: "compra" | "consulta"; diferencia_pct: number | null } | null;
}

export interface ResumenJornada {
  fecha: string;
  total: number;
  por_proveedor: { proveedor_id: string; nombre: string; total: number; compras: number }[];
  productos: ResumenProductoJornada[];
  aumentaron: number;
  bajaron: number;
  iguales: number;
  nuevos: number;
  diferencia_total: number;
  pendientes: string[];
  sin_stock: string[];
  /** Gasto por sucursal (resúmenes viejos no lo tienen). */
  por_sucursal?: { sucursal: Sucursal | null; total: number; compras: number }[];
  /** Qué mercadería va a cada sucursal. */
  reparto?: RepartoSucursal[];
}

export interface RepartoSucursal {
  sucursal: Sucursal | null;
  total: number;
  productos: { nombre: string; cantidad: number; unidad: string | null; unidades_por_bulto: number | null; proveedor: string }[];
}

export interface Estado {
  rol: Rol;
  items: Item[];
  productos: Producto[];
  proveedores: Proveedor[];
  precios: Precio[];
  consultas: Precio[];
  jornada: Jornada | null;
  servidor_at: string;
  realtime: { url: string; key: string; topic: string } | null;
}

// ---- Operaciones (cola offline) ----

/** Cada operación lleva quién la hizo (id de persona); el servidor la valida contra el link usado. */
export type Op = OpSinAutor & { por?: string | null };

type OpSinAutor =
  | { id: string; ts: number; tipo: "item.upsert"; datos: Partial<Item> & { id: string } }
  | { id: string; ts: number; tipo: "item.sumar"; datos: { id: string; delta: number; unidad?: string | null } }
  | { id: string; ts: number; tipo: "item.borrar"; datos: { id: string } }
  | { id: string; ts: number; tipo: "proveedor.upsert"; datos: { id: string; nombre: string; telefono?: string | null; notas?: string | null } }
  | {
      id: string;
      ts: number;
      tipo: "precio.registrar";
      datos: {
        id: string;
        item_id: string | null;
        producto_id: string | null;
        nombre: string;
        marca: string | null;
        presentacion: string | null;
        proveedor_id: string;
        proveedor_nombre: string;
        cantidad: number;
        unidad: string | null;
        unidades_por_bulto: number | null;
        precio_unidad_compra: number;
        descuento_pct: number;
        fecha: string;
        /** Cantidad que se descuenta del renglón de la lista, en SU unidad. null = no descontar. */
        cantidad_lista: number | null;
        /** Compra repartida entre sucursales: las partes comparten grupo. */
        grupo_id?: string | null;
      };
    }
  | { id: string; ts: number; tipo: "precio.anular"; datos: { id: string } }
  | {
      id: string;
      ts: number;
      tipo: "consulta.registrar";
      datos: {
        id: string;
        item_id: string | null;
        producto_id: string | null;
        nombre: string;
        marca: string | null;
        presentacion: string | null;
        proveedor_id: string;
        proveedor_nombre: string;
        unidad: string | null;
        unidades_por_bulto: number | null;
        precio_unidad_compra: number;
        descuento_pct: number;
        fecha: string;
        notas: string | null;
      };
    }
  | { id: string; ts: number; tipo: "consulta.anular"; datos: { id: string } }
  | { id: string; ts: number; tipo: "jornada.iniciar"; datos: { id: string } }
  | { id: string; ts: number; tipo: "jornada.finalizar"; datos: { id: string } };

export type TipoOp = Op["tipo"];

export interface Movimiento {
  id: string;
  fecha: string;
  por: string | null;
  accion: string;
  sucursal: Sucursal | null;
  detalle: string;
}
