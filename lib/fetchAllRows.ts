import { supabaseAdmin } from "@/lib/supabaseAdmin";

const PAGE_SIZE = 1000;

// PostgREST limita cada respuesta a 1000 filas por defecto — una query
// sin filtro acotado (ej: traer todo el catálogo) se trunca en
// silencio si la tabla supera ese tamaño. Esta función pagina con
// .range() hasta agotar los resultados. `filter` es opcional para
// poder aplicar .eq()/.gte()/etc. antes de paginar.
export async function fetchAllRows<T>(
  table: string,
  select: string,
  filter?: (qb: any) => any
): Promise<T[]> {
  const all: T[] = [];
  let offset = 0;
  while (true) {
    let qb = supabaseAdmin.from(table).select(select);
    if (filter) qb = filter(qb);
    const { data, error } = await qb.range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return all;
}

// M6: paginador genérico para consultas ya armadas. A diferencia de
// fetchAllRows, recibe una función que construye la consulta completa (con
// sus filtros y un ORDER BY estable, p. ej. created_at + id) para que las
// páginas no se pisen ni salteen filas. Corta cuando una página viene corta.
export async function fetchAllPages<T>(
  build: () => { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }> },
  pageSize: number = PAGE_SIZE
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await build().range(offset, offset + pageSize - 1);
    if (error) throw error instanceof Error ? error : new Error(JSON.stringify(error));
    const rows = (Array.isArray(data) ? data : []) as T[];
    all.push(...rows);
    if (rows.length < pageSize) break;
  }
  return all;
}
