// Tipos compartidos entre cliente y servidor.

export type Rol = "dueno" | "comprador";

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
  tendencia: "sube" | "baja" | "igual" | "nuevo";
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
}

export interface Estado {
  rol: Rol;
  items: Item[];
  productos: Producto[];
  proveedores: Proveedor[];
  precios: Precio[];
  jornada: Jornada | null;
  servidor_at: string;
  realtime: { url: string; key: string; topic: string } | null;
}

// ---- Operaciones (cola offline) ----

export type Op =
  | { id: string; ts: number; tipo: "item.upsert"; datos: Partial<Item> & { id: string } }
  | { id: string; ts: number; tipo: "item.sumar"; datos: { id: string; delta: number } }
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
      };
    }
  | { id: string; ts: number; tipo: "precio.anular"; datos: { id: string } }
  | { id: string; ts: number; tipo: "jornada.iniciar"; datos: { id: string } }
  | { id: string; ts: number; tipo: "jornada.finalizar"; datos: { id: string } };

export type TipoOp = Op["tipo"];
