// Persistencia en Firestore (colecciones secop_*).
//
//   secop_config/ajustes             configuración (líneas, pesos, aviso, WhatsApp)
//   secop_config/ultima_consulta     día y resultado de la última consulta que terminó bien
//   secop_procesos/{idProceso}       procesos del tablero, con estado interno e historial
//   secop_plazos_cortos/{portafolio} registro de procesos con plazo corto
//   secop_fuera/{día}_{parte}        lo de nuestras líneas que no pasó los filtros, por día de publicación
//   secop_ejecuciones/{auto}         cada consulta a SECOP (para métricas e historial)
//   secop_envios/{auto}              cada correo o mensaje de WhatsApp enviado o fallido
//
// Las consultas evitan combinar filtros con orden para no necesitar índices compuestos.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { diaColombia, ESTADOS_EN_CURSO, ESTADOS_INTERNOS, MOTIVOS_DESCARTE } from '@secop/shared';
import { db, col } from './firebase.js';
import { DEFAULTS, VIGILANCIA, normalizarVigilancia } from './defaults.js';

const LOTE = 400; // Firestore admite hasta 500 escrituras por lote

// Estados que se revisan en cada consulta ("cotizando" es el nombre anterior de "interesante").
const ACTIVOS = ['nuevo', ...ESTADOS_EN_CURSO, 'cotizando'];
const guardadoComo = (estado) => (estado === 'interesante' ? ['interesante', 'cotizando'] : [estado]);

const CAMPOS_INTERNOS = ['id', 'primeraVez', 'alertadoEn', 'diaDeteccion', 'avisoPendiente', 'estadoInterno', 'motivoDescarte', 'responsable', 'notas',
  'actualizado', 'historial', 'seguidoPor', 'archivado', 'cambios', 'ejecucionId',
  // Se calculan al leer (ver enriquecer en vigilancia.js)
  'puntaje', 'detallePuntaje', 'diasCierre', 'diasOtorgados', 'plazoCorto'];

/** Convierte Timestamps a texto ISO para enviar al navegador. */
function aJson(valor) {
  if (valor instanceof Timestamp) return valor.toDate().toISOString();
  if (Array.isArray(valor)) return valor.map(aJson);
  if (valor && typeof valor === 'object') return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, aJson(v)]));
  return valor;
}

function docAProceso(d) {
  const p = aJson({ ...d.data(), id: d.id });
  if (p.estadoInterno === 'cotizando') p.estadoInterno = 'interesante';
  return p;
}

/** Solo los datos que vienen de SECOP y del puntaje (sin el estado interno). */
function datosSecop(p) {
  const datos = { ...p };
  for (const k of CAMPOS_INTERNOS) delete datos[k];
  // Una adjudicación ya registrada no se borra porque una verificación posterior falle o no la vea.
  if (!datos.avance) delete datos.avance;
  // Ni un enlace ya guardado porque esta carga aún no lo traiga.
  if (!datos.url) delete datos.url;
  return datos;
}

const usuarioCorto = (u) => (u ? u.email || u.uid : 'sistema');

// ---------- Ajustes ----------
export async function getAjustes() {
  const snap = await col.config.doc('ajustes').get();
  const guardado = snap.exists ? aJson(snap.data()) : {};
  const antes = guardado.alerta || {};
  const v = guardado.vigilancia || {};
  return {
    ...guardado,
    alerta: { ...DEFAULTS.alerta, ...antes },
    vigilancia: normalizarVigilancia({
      ...v,
      // Configuración anterior a la vigilancia por líneas: se respeta si la alerta estaba apagada y la revisión de cada hora.
      aviso: { activo: antes.activa ?? true, ...(v.aviso || {}) },
      cadaHora: {
        activa: antes.cadaHoraActiva ?? false, desde: antes.cadaHoraDesde, hasta: antes.cadaHoraHasta, ...(v.cadaHora || {}),
      },
    }),
  };
}

export async function setAjustes({ alerta, vigilancia }, usuario) {
  const actual = await getAjustes();
  const nuevos = {
    ...actual,
    alerta: { ...actual.alerta, ...(alerta || {}) },
    vigilancia: normalizarVigilancia({ ...actual.vigilancia, ...(vigilancia || {}) }),
  };
  await col.config.doc('ajustes').set({ ...nuevos, actualizado: FieldValue.serverTimestamp(), actualizadoPor: usuarioCorto(usuario) });
  return getAjustes();
}

/** Vuelve a las líneas, pesos y umbrales iniciales. Conserva destinatarios, horas y WhatsApp. */
export async function restaurarAjustes(usuario) {
  const { vigilancia } = await getAjustes();
  const { consulta, aviso, cadaHora } = vigilancia;
  return setAjustes({ vigilancia: { ...structuredClone(VIGILANCIA), consulta, aviso, cadaHora } }, usuario);
}

// ---------- Procesos ----------
/** Lo que la consulta diaria vuelve a revisar: sin revisar y en curso. */
export async function procesosActivos() {
  const snap = await col.procesos.where('estadoInterno', 'in', ACTIVOS).get();
  return snap.docs.map(docAProceso);
}

/** Procesos ya guardados (en cualquier estado) de esos portafolios o con esos ids. */
export async function buscarGuardados({ portafolios, ids }) {
  const encontrados = new Map();
  for (let i = 0; i < portafolios.length; i += 30) {
    const snap = await col.procesos.where('portafolio', 'in', portafolios.slice(i, i + 30)).get();
    for (const d of snap.docs) encontrados.set(d.id, docAProceso(d));
  }
  // Los guardados antes de tener el portafolio solo se encuentran por id.
  const faltan = ids.filter((id) => !encontrados.has(id));
  for (let i = 0; i < faltan.length; i += 300) {
    const snaps = await db.getAll(...faltan.slice(i, i + 300).map((id) => col.procesos.doc(id)));
    for (const d of snaps) if (d.exists) encontrados.set(d.id, docAProceso(d));
  }
  return [...encontrados.values()];
}

async function escribirEnLotes(lista, escribir) {
  for (let i = 0; i < lista.length; i += LOTE) {
    const lote = db.batch();
    for (const x of lista.slice(i, i + LOTE)) escribir(lote, x);
    await lote.commit();
  }
}

const iguales = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Crea los procesos nuevos del tablero. */
export const crearProcesos = (procesos, { dia, ejecucionId }) => escribirEnLotes(procesos, (lote, p) => lote.set(col.procesos.doc(p.id), {
  ...datosSecop(p),
  idSecop: p.id,
  primeraVez: FieldValue.serverTimestamp(),
  diaDeteccion: dia,
  avisoPendiente: true, // hasta que salga en un correo: si el envío falla, va en el siguiente
  ejecucionId,
  estadoInterno: 'nuevo',
  responsable: '',
  notas: '',
  historial: [],
  actualizado: FieldValue.serverTimestamp(),
}));

/**
 * Actualiza los datos de SECOP de procesos ya guardados, sin tocar lo que marcó el equipo.
 * cambios: [{ guardado, datos, cambios }]. Solo escribe los que traen algo distinto.
 */
export async function actualizarProcesos(lista) {
  const distintos = lista.map(({ guardado, datos, cambios }) => {
    const nuevos = { ...datosSecop(datos), idSecop: datos.id };
    const dif = Object.fromEntries(Object.entries(nuevos).filter(([k, v]) => v !== undefined && !iguales(v, guardado[k])));
    return { id: guardado.id, dif, cambios };
  }).filter((x) => Object.keys(x.dif).length);
  await escribirEnLotes(distintos, (lote, { id, dif, cambios }) => lote.update(col.procesos.doc(id), {
    ...dif,
    ...(cambios.length ? { cambios: FieldValue.arrayUnion(...cambios) } : {}),
    actualizado: FieldValue.serverTimestamp(),
  }));
  return distintos.length;
}

export const marcarAvisados = (ids) => escribirEnLotes(ids, (lote, id) => lote.update(col.procesos.doc(id), { avisoPendiente: false }));

// ---------- Plazos cortos y lo que quedó por fuera ----------
/** Agrega al registro los plazos cortos que no estaban. Devuelve cuántos eran nuevos. */
export async function registrarPlazosCortos(lista) {
  const nuevos = [];
  for (let i = 0; i < lista.length; i += 300) {
    const parte = lista.slice(i, i + 300);
    const snaps = await db.getAll(...parte.map((x) => col.plazosCortos.doc(x.id)));
    snaps.forEach((s, k) => { if (!s.exists) nuevos.push(parte[k]); });
  }
  await escribirEnLotes(nuevos, (lote, { id, ...x }) => lote.set(col.plazosCortos.doc(id), { ...x, detectado: FieldValue.serverTimestamp() }));
  return nuevos.length;
}

/** Plazos cortos que ya habían cerrado al aparecer en datos abiertos y no han salido en un aviso. */
export async function plazosCerradosPendientes() {
  const snap = await col.plazosCortos.where('avisoPendiente', '==', true).get();
  return snap.docs.map((d) => aJson({ ...d.data(), id: d.id }));
}
export const marcarPlazosAvisados = (ids) => escribirEnLotes(ids, (lote, id) => lote.update(col.plazosCortos.doc(id), { avisoPendiente: false }));

const POR_PARTE = 1000; // un documento admite 1 MB
/** porDia: Map día → filas compactas. Van como texto JSON: así Firestore no indexa cada campo de cada fila. */
export async function guardarFuera(porDia) {
  const documentos = [...porDia].flatMap(([dia, filas]) => {
    const partes = Math.max(1, Math.ceil(filas.length / POR_PARTE));
    return Array.from({ length: partes }, (_, n) => ({
      id: `${dia}_${n}`, dia, partes, total: filas.length, datos: JSON.stringify(filas.slice(n * POR_PARTE, (n + 1) * POR_PARTE)),
    }));
  });
  for (const { id, ...x } of documentos) await col.fuera.doc(id).set({ ...x, actualizado: FieldValue.serverTimestamp() });
}

export async function leerFuera(dia) {
  const primera = await col.fuera.doc(`${dia}_0`).get();
  if (!primera.exists) return [];
  const resto = Array.from({ length: primera.get('partes') - 1 }, (_, i) => col.fuera.doc(`${dia}_${i + 1}`));
  const partes = resto.length ? await db.getAll(...resto) : [];
  return [primera, ...partes].filter((d) => d.exists).flatMap((d) => JSON.parse(d.get('datos')));
}

/** Pasa a seguimiento un proceso visto en Buscar o en "Fuera de filtros" (lo crea si no existía). */
export async function seguirProceso(p, usuario, estado = 'revisar') {
  const [guardado] = await buscarGuardados({ portafolios: p.portafolio ? [p.portafolio] : [], ids: [p.id] });
  const ref = col.procesos.doc(guardado?.id || p.id);
  const fecha = new Date();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const de = snap.exists ? snap.get('estadoInterno') : null;
    const cambio = { fecha, de, a: estado, por: usuarioCorto(usuario) };
    if (snap.exists) {
      tx.set(ref, {
        ...datosSecop(p),
        estadoInterno: estado,
        historial: FieldValue.arrayUnion(cambio),
        actualizado: FieldValue.serverTimestamp(),
      }, { merge: true });
    } else {
      tx.set(ref, {
        ...datosSecop(p),
        primeraVez: FieldValue.serverTimestamp(),
        estadoInterno: estado,
        diaDeteccion: diaColombia(fecha),
        seguidoPor: usuarioCorto(usuario),
        responsable: '',
        notas: '',
        historial: [cambio],
        actualizado: FieldValue.serverTimestamp(),
      });
    }
  });
  return obtenerProceso(ref.id);
}

export async function obtenerProceso(id) {
  const snap = await col.procesos.doc(id).get();
  return snap.exists ? docAProceso(snap) : null;
}

export async function listarProcesos({ estado }) {
  const snap = await col.procesos.where('estadoInterno', 'in', guardadoComo(estado)).get();
  return snap.docs.map(docAProceso);
}

export async function actualizarSeguimiento(id, { estadoInterno, motivoDescarte, responsable, notas }, usuario) {
  if (estadoInterno && !ESTADOS_INTERNOS.includes(estadoInterno)) {
    throw Object.assign(new Error(`Estado no válido: ${estadoInterno}`), { status: 400 });
  }
  if (estadoInterno === 'descartado' && !Object.hasOwn(MOTIVOS_DESCARTE, motivoDescarte || '')) {
    throw Object.assign(new Error('Elija el motivo del descarte'), { status: 400 });
  }
  const ref = col.procesos.doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw Object.assign(new Error('Proceso no encontrado'), { status: 404 });
    const cambios = { actualizado: FieldValue.serverTimestamp() };
    if (responsable !== undefined) cambios.responsable = String(responsable).slice(0, 120);
    if (notas !== undefined) cambios.notas = String(notas).slice(0, 5000);
    const de = snap.get('estadoInterno');
    if (estadoInterno && estadoInterno !== de) {
      cambios.estadoInterno = estadoInterno;
      const motivo = estadoInterno === 'descartado' ? MOTIVOS_DESCARTE[motivoDescarte] : null;
      cambios.motivoDescarte = estadoInterno === 'descartado' ? motivoDescarte : FieldValue.delete();
      cambios.historial = FieldValue.arrayUnion({ fecha: new Date(), de, a: estadoInterno, por: usuarioCorto(usuario), ...(motivo ? { motivo } : {}) });
    }
    tx.update(ref, cambios);
  });
  return obtenerProceso(id);
}

/** Guarda lo que se averiguó sobre adjudicación/evaluación (Map id → avance). */
export async function guardarAvance(avance) {
  const pares = [...avance.entries()];
  for (let i = 0; i < pares.length; i += LOTE) {
    const lote = db.batch();
    for (const [id, a] of pares.slice(i, i + LOTE)) {
      lote.set(col.procesos.doc(id), { avance: a, actualizado: FieldValue.serverTimestamp() }, { merge: true });
    }
    await lote.commit();
  }
}

/**
 * Cambios de estado que hace el sistema: un proceso sin revisar que ya no cumple los filtros pasa a
 * "vencido", y vuelve a "nuevo" si los cumple otra vez (una adenda que amplía el cierre, una palabra
 * nueva). Si alguien lo movió mientras tanto, no se toca.
 */
export async function moverPorSistema(lista) {
  let movidos = 0;
  for (let i = 0; i < lista.length; i += 20) {
    const r = await Promise.allSettled(lista.slice(i, i + 20).map(({ id, de, a, motivo }) => db.runTransaction(async (tx) => {
      const ref = col.procesos.doc(id);
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get('estadoInterno') !== de) return false;
      tx.update(ref, {
        estadoInterno: a,
        archivado: a === 'vencido' ? { fecha: new Date(), motivo } : FieldValue.delete(),
        ...(a === 'vencido' ? { avisoPendiente: false } : {}),
        historial: FieldValue.arrayUnion({ fecha: new Date(), de, a, por: 'sistema', motivo }),
        actualizado: FieldValue.serverTimestamp(),
      });
      return true;
    })));
    const fallidos = r.filter((x) => x.status === 'rejected');
    if (fallidos.length) console.error(`[consulta] ${fallidos.length} cambios de estado fallaron:`, fallidos[0].reason?.message);
    movidos += r.filter((x) => x.status === 'fulfilled' && x.value).length;
  }
  return movidos;
}

export async function conteoPorEstado() {
  const pares = await Promise.all(ESTADOS_INTERNOS.map(async (e) => {
    const r = await col.procesos.where('estadoInterno', 'in', guardadoComo(e)).count().get();
    return [e, r.data().count];
  }));
  return Object.fromEntries(pares);
}

// ---------- Ejecuciones y envíos ----------
export async function iniciarEjecucion(origen, usuario) {
  const ref = await col.ejecuciones.add({
    inicio: FieldValue.serverTimestamp(),
    fin: null,
    origen,
    por: usuarioCorto(usuario),
  });
  return ref.id;
}

export async function terminarEjecucion(id, datos) {
  await col.ejecuciones.doc(id).set({ ...datos, fin: FieldValue.serverTimestamp() }, { merge: true });
}

const refUltima = () => col.config.doc('ultima_consulta');
export async function getUltimaConsulta() {
  const snap = await refUltima().get();
  return snap.exists ? aJson(snap.data()) : null;
}
export const setUltimaConsulta = (datos) => refUltima().set({ ...datos, fin: FieldValue.serverTimestamp() });

export async function listarEjecuciones(limite = 20) {
  const snap = await col.ejecuciones.orderBy('inicio', 'desc').limit(limite).get();
  return snap.docs.map((d) => aJson({ id: d.id, ...d.data() }));
}

export async function ejecucionesDesde(desde) {
  const snap = await col.ejecuciones.where('inicio', '>=', Timestamp.fromDate(desde)).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function registrarEnvios(envios) {
  for (let i = 0; i < envios.length; i += LOTE) {
    const lote = db.batch();
    for (const e of envios.slice(i, i + LOTE)) lote.set(col.envios.doc(), { ...e, fecha: FieldValue.serverTimestamp() });
    await lote.commit();
  }
}
