"use client";
// Guarda el último dictado (audio o texto) en el celular hasta que se confirme,
// para no perderlo si falla la interpretación, se corta internet o se cierra la app.

export interface DictadoPendiente {
  audio?: Blob;
  texto?: string;
  fecha: number;
}

const DB = "sjc-dictados";
const STORE = "pendiente";
const CLAVE = "ultimo";

function abrir(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx<T>(modo: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await abrir();
    return await new Promise<T | undefined>((res) => {
      const t = db.transaction(STORE, modo);
      const req = fn(t.objectStore(STORE));
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(undefined);
      t.oncomplete = () => db.close();
    });
  } catch {
    return undefined;
  }
}

export async function guardarPendiente(p: DictadoPendiente): Promise<void> {
  await tx("readwrite", (s) => s.put(p, CLAVE));
}

export async function leerPendiente(): Promise<DictadoPendiente | null> {
  return ((await tx<DictadoPendiente>("readonly", (s) => s.get(CLAVE))) as DictadoPendiente | undefined) ?? null;
}

export async function borrarPendiente(): Promise<void> {
  await tx("readwrite", (s) => s.delete(CLAVE));
}
