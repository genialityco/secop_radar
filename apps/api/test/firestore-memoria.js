// Firestore en memoria con lo que usa la API: documentos, consultas simples, lotes y transacciones.
import { Timestamp } from 'firebase-admin/firestore';

const datos = new Map(); // "coleccion/id" → objeto
const tipo = (v) => v?.constructor?.name;
export const contador = { escrituras: 0, lecturas: 0 };

function valor(v) {
  if (v instanceof Date) return Timestamp.fromDate(v);
  if (v instanceof Timestamp || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    return v.map((x) => {
      if (x === undefined || Array.isArray(x)) throw new Error('Firestore no admite undefined ni arreglos dentro de arreglos');
      return valor(x);
    });
  }
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, valor(x)]));
}

function aplicar(destino, cambios) {
  for (const [k, v] of Object.entries(cambios)) {
    if (v === undefined) continue;
    if (tipo(v) === 'DeleteTransform') delete destino[k];
    else if (tipo(v) === 'ServerTimestampTransform') destino[k] = Timestamp.now();
    else if (tipo(v) === 'ArrayUnionTransform') destino[k] = [...(destino[k] || []), ...v.elements.map(valor)];
    else destino[k] = valor(v);
  }
  return destino;
}

const foto = (ref) => {
  contador.lecturas++;
  const d = datos.get(ref.ruta);
  return { id: ref.id, ref, exists: Boolean(d), data: () => (d ? { ...d } : undefined), get: (k) => d?.[k] };
};

class Doc {
  constructor(coleccion, id) { this.id = id; this.ruta = `${coleccion}/${id}`; }
  async get() { return foto(this); }
  async set(d, { merge = false } = {}) { contador.escrituras++; datos.set(this.ruta, aplicar(merge ? { ...(datos.get(this.ruta) || {}) } : {}, d)); }
  async update(d) {
    if (!datos.has(this.ruta)) throw new Error(`NOT_FOUND ${this.ruta}`);
    return this.set(d, { merge: true });
  }
  async delete() { datos.delete(this.ruta); }
  onSnapshot() { return () => {}; }
}

const comparable = (v) => (v instanceof Timestamp ? v.toMillis() : v);
class Consulta {
  constructor(coleccion, pasos = []) { this.coleccion = coleccion; this.pasos = pasos; }
  con(paso) { return new Consulta(this.coleccion, [...this.pasos, paso]); }
  where(campo, op, v) {
    if (op === 'in' && (v.length > 30 || !v.length)) throw new Error('"in" admite de 1 a 30 valores');
    const x = comparable(valor(v));
    return this.con((l) => l.filter((d) => {
      const y = comparable(d.get(campo));
      if (y === undefined) return false;
      return op === '==' ? y === x : op === 'in' ? v.includes(y) : op === '>=' ? y >= x : (() => { throw new Error(op); })();
    }));
  }
  orderBy(campo, dir = 'asc') {
    return this.con((l) => l.filter((d) => d.get(campo) !== undefined)
      .sort((a, b) => (comparable(a.get(campo)) - comparable(b.get(campo))) * (dir === 'desc' ? -1 : 1)));
  }
  limit(n) { return this.con((l) => l.slice(0, n)); }
  select() { return this; }
  count() { return { get: async () => { const n = (await this.get()).docs.length; return { data: () => ({ count: n }) }; } }; }
  async get() {
    const todos = [...datos.keys()].filter((k) => k.startsWith(`${this.coleccion}/`)).map((k) => foto(new Doc(this.coleccion, k.slice(this.coleccion.length + 1))));
    return { docs: this.pasos.reduce((l, f) => f(l), todos) };
  }
}
let serie = 0;
class Coleccion extends Consulta {
  doc(id = `auto${++serie}`) { return new Doc(this.coleccion, id); }
  async add(d) { const ref = this.doc(); await ref.set(d); return ref; }
}

export const db = {
  batch() {
    const ops = [];
    return {
      set: (ref, d, o) => ops.push(() => ref.set(d, o)),
      update: (ref, d) => ops.push(() => ref.update(d)),
      commit: async () => {
        if (ops.length > 500) throw new Error('Lote de más de 500 escrituras');
        for (const op of ops) await op();
      },
    };
  },
  getAll: async (...refs) => refs.filter((r) => r instanceof Doc).map(foto),
  runTransaction: async (fn) => {
    const ops = [];
    const r = await fn({ get: async (ref) => foto(ref), set: (ref, d, o) => ops.push(() => ref.set(d, o)), update: (ref, d) => ops.push(() => ref.update(d)) });
    for (const op of ops) await op();
    return r;
  },
};
export const auth = {};
export const proyecto = 'memoria';
export const col = Object.fromEntries(Object.entries({
  config: 'config', procesos: 'procesos', plazosCortos: 'plazos', fuera: 'fuera', ejecuciones: 'ejecuciones', envios: 'envios', whatsappWeb: 'wa',
}).map(([k, v]) => [k, new Coleccion(v)]));
export const vaciar = () => datos.clear();
