// Métricas a partir de Firestore. Las cifras por día, línea y modalidad salen de
// secop_ejecuciones (pocas lecturas); el embudo, de conteos y de los procesos en seguimiento.
import { ESTADOS_INTERNOS, MOTIVOS_DESCARTE, diaColombia } from '@secop/shared';
import { col } from './firebase.js';
import { ejecucionesDesde } from './store.js';

const ESTADOS_CON_VALOR = ['revisar', 'interesante', 'ofertado', 'ganado', 'perdido'];

/**
 * Nuevos y descartados (muchos) se cuentan con count(); los que están en seguimiento
 * (pocos) se leen solo con estado y precio para sumar su valor. Así no hace falta un
 * índice compuesto, que habría que crear en el proyecto que se comparte con Gen-ON.
 */
async function embudo() {
  const [seguimiento, ...conteos] = await Promise.all([
    col.procesos.where('estadoInterno', 'in', [...ESTADOS_CON_VALOR, 'cotizando']).select('estadoInterno', 'precioBase').get(),
    ...ESTADOS_INTERNOS.filter((e) => !ESTADOS_CON_VALOR.includes(e))
      .map(async (estado) => ({ estado, n: (await col.procesos.where('estadoInterno', '==', estado).count().get()).data().count })),
  ]);
  const acumulado = Object.fromEntries(ESTADOS_CON_VALOR.map((e) => [e, { n: 0, valor: 0 }]));
  for (const d of seguimiento.docs) {
    const guardado = d.get('estadoInterno');
    const a = acumulado[guardado === 'cotizando' ? 'interesante' : guardado]; // "cotizando": nombre anterior
    a.n += 1;
    a.valor += Number(d.get('precioBase')) || 0;
  }
  return ESTADOS_INTERNOS.map((estado) => (ESTADOS_CON_VALOR.includes(estado)
    ? { estado, ...acumulado[estado] }
    : { estado, n: conteos.find((c) => c.estado === estado).n, valor: null }));
}

/** Descartados por motivo: con esto se afinan las palabras y los códigos. */
const descartes = () => Promise.all(Object.entries(MOTIVOS_DESCARTE).map(async ([motivo, nombre]) => ({
  nombre, n: (await col.procesos.where('motivoDescarte', '==', motivo).count().get()).data().count,
})));

const sumarMapa = (destino, origen = {}) => {
  for (const [k, v] of Object.entries(origen)) destino[k] = (destino[k] || 0) + v;
  return destino;
};

export async function metricas({ dias = 30 } = {}) {
  const desde = new Date(Date.now() - dias * 86_400_000);
  const [filasEmbudo, ejecuciones, porMotivo, envios] = await Promise.all([
    embudo(), ejecucionesDesde(desde), descartes(), col.envios.where('fecha', '>=', desde).select('fecha', 'ok').get(),
  ]);

  // Serie diaria con todos los días del rango, aunque no haya ejecuciones.
  const porDia = new Map();
  for (let i = dias - 1; i >= 0; i--) {
    porDia.set(diaColombia(Date.now() - i * 86_400_000), { dia: null, nuevos: 0, mensajes: 0, ejecuciones: 0, errores: 0 });
  }
  const porLinea = {};
  const porModalidad = {};
  let valorNuevos = 0;

  for (const e of ejecuciones) {
    if (!e.inicio) continue;
    const dia = diaColombia(e.inicio.toDate());
    const fila = porDia.get(dia);
    if (fila) {
      fila.nuevos += e.nuevos || 0;
      fila.ejecuciones += 1;
      if (e.error) fila.errores += 1;
    }
    sumarMapa(porLinea, e.nuevosPorLinea);
    sumarMapa(porModalidad, e.nuevosPorModalidad);
    valorNuevos += e.valorNuevos || 0;
  }

  for (const d of envios.docs) {
    const fila = d.get('ok') && d.get('fecha') ? porDia.get(diaColombia(d.get('fecha').toDate())) : null;
    if (fila) fila.mensajes += 1;
  }

  const serie = [...porDia.entries()].map(([dia, f]) => ({ ...f, dia }));
  const total = (k) => serie.reduce((s, f) => s + f[k], 0);
  const n = Object.fromEntries(filasEmbudo.map((f) => [f.estado, f.n]));
  const cerrados = (n.ganado || 0) + (n.perdido || 0);
  const ordenar = (obj) => Object.entries(obj).map(([nombre, v]) => ({ nombre, n: v })).sort((a, b) => b.n - a.n);

  return {
    dias,
    totales: {
      nuevos: total('nuevos'),
      mensajes: total('mensajes'),
      ejecuciones: total('ejecuciones'),
      ejecucionesConError: total('errores'),
      valorNuevos,
      tasaExito: cerrados ? (n.ganado || 0) / cerrados : null,
    },
    serie,
    porLinea: ordenar(porLinea),
    porModalidad: ordenar(porModalidad),
    porMotivo: porMotivo.filter((x) => x.n).sort((a, b) => b.n - a.n),
    embudo: filasEmbudo,
  };
}
