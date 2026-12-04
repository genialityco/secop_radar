// Persistencia en Firestore (colecciones secop_*).
//
//   secop_config/ajustes        configuración (perfiles, exclusiones, alerta)
//   secop_procesos/{idProceso}  procesos detectados o seguidos, con estado interno e historial
//   secop_ejecuciones/{auto}    cada revisión de SECOP (para métricas e historial)
//   secop_envios/{auto}         cada mensaje de WhatsApp enviado o fallido
//
// Las consultas evitan combinar filtros con orden para no necesitar índices compuestos.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { ESTADOS_INTERNOS, ESTADOS_SEGUIMIENTO } from '@secop/shared';
import { db, col } from './firebase.js';
import { DEFAULTS } from './defaults.js';

const LOTE = 400; // Firestore admite hasta 500 escrituras por lote

const CAMPOS_INTERNOS = ['primeraVez', 'alertadoEn', 'estadoInterno', 'responsable', 'notas', 'actualizado', 'historial', 'seguidoPor', 'archivado'];

/** Convierte Timestamps a texto ISO para enviar al navegador. */
function aJson(valor) {
  if (valor instanceof Timestamp) return valor.toDate().toISOString();
  if (Array.isArray(valor)) return valor.map(aJson);
  if (valor && typeof valor === 'object') return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, aJson(v)]));
  return valor;
}

const docAProceso = (d) => aJson({ id: d.id, ...d.data() });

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
  const guardado = snap.exists ? snap.data() : {};
  return {
    ...structuredClone(DEFAULTS),
    ...guardado,
    alerta: { ...DEFAULTS.alerta, ...(guardado.alerta || {}) },
    bonusModalidad: guardado.bonusModalidad || { ...DEFAULTS.bonusModalidad },
  };
}

export async function setAjustes(nuevos, usuario) {
  const actual = await getAjustes();
  const merged = {
    ...actual,
    ...nuevos,
    alerta: { ...actual.alerta, ...(nuevos.alerta || {}) },
  };
  await col.config.doc('ajustes').set({ ...merged, actualizado: FieldValue.serverTimestamp(), actualizadoPor: usuarioCorto(usuario) });
  return merged;
}

export async function restaurarAjustes() {
  await col.config.doc('ajustes').delete();
  return getAjustes();
}

// ---------- Procesos ----------
async function existentes(ids) {
  const conocidos = new Set();
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map((id) => col.procesos.doc(id));
    if (!refs.length) continue;
    const snaps = await db.getAll(...refs, { fieldMask: ['estadoInterno'] });
    for (const s of snaps) if (s.exists) conocidos.add(s.id);
  }
  return conocidos;
}

/**
 * Guarda los procesos encontrados por una revisión. Los nuevos se crean con estado "nuevo";
 * a los que ya existían solo se les actualizan los datos de SECOP y el puntaje.
 * Devuelve el conjunto de ids que eran nuevos.
 */
export async function guardarEncontrados(procesos, { ejecucionId } = {}) {
  const conocidos = await existentes(procesos.map((p) => p.id));
  const ahora = FieldValue.serverTimestamp();
  for (let i = 0; i < procesos.length; i += LOTE) {
    const lote = db.batch();
    for (const p of procesos.slice(i, i + LOTE)) {
      const ref = col.procesos.doc(p.id);
      if (conocidos.has(p.id)) {
        lote.set(ref, { ...datosSecop(p), actualizado: ahora }, { merge: true });
      } else {
        lote.set(ref, {
          ...datosSecop(p),
          primeraVez: ahora,
          alertadoEn: ahora,
          ejecucionId: ejecucionId || null,
          estadoInterno: 'nuevo',
          responsable: '',
          notas: '',
          historial: [],
          actualizado: ahora,
        });
      }
    }
    await lote.commit();
  }
  return new Set(procesos.map((p) => p.id).filter((id) => !conocidos.has(id)));
}

/** Pasa a seguimiento un proceso visto en Buscar (lo crea si no existía). */
export async function seguirProceso(p, usuario) {
  const ref = col.procesos.doc(p.id);
  const fecha = new Date();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const de = snap.exists ? snap.get('estadoInterno') : null;
    const cambio = { fecha, de, a: 'interesante', por: usuarioCorto(usuario) };
    if (snap.exists) {
      tx.set(ref, {
        ...datosSecop(p),
        estadoInterno: 'interesante',
        historial: FieldValue.arrayUnion(cambio),
        actualizado: FieldValue.serverTimestamp(),
      }, { merge: true });
    } else {
      tx.set(ref, {
        ...datosSecop(p),
        primeraVez: FieldValue.serverTimestamp(),
        alertadoEn: null,
        estadoInterno: 'interesante',
        seguidoPor: usuarioCorto(usuario),
        responsable: '',
        notas: '',
        historial: [cambio],
        actualizado: FieldValue.serverTimestamp(),
      });
    }
  });
  return obtenerProceso(p.id);
}

export async function obtenerProceso(id) {
  const snap = await col.procesos.doc(id).get();
  return snap.exists ? docAProceso(snap) : null;
}

/**
 * estado: uno de ESTADOS_INTERNOS, o 'seguimiento' (todos menos nuevos y descartados).
 */
export async function listarProcesos({ estado = 'seguimiento' } = {}) {
  const q = estado === 'seguimiento'
    ? col.procesos.where('estadoInterno', 'in', ESTADOS_SEGUIMIENTO)
    : col.procesos.where('estadoInterno', '==', estado);
  const snap = await q.get();
  return snap.docs.map(docAProceso);
}

export async function actualizarSeguimiento(id, { estadoInterno, responsable, notas }, usuario) {
  if (estadoInterno && !ESTADOS_INTERNOS.includes(estadoInterno)) {
    throw Object.assign(new Error(`Estado no válido: ${estadoInterno}`), { status: 400 });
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
      cambios.historial = FieldValue.arrayUnion({ fecha: new Date(), de, a: estadoInterno, por: usuarioCorto(usuario) });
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
 * Archiva como "vencido" lo que seguía en la Bandeja sin revisar y ya cerró o se adjudicó.
 * Solo si sigue en "nuevo" (si alguien lo movió mientras tanto, no se toca).
 */
export async function archivarVencidos(lista) {
  let archivados = 0;
  for (let i = 0; i < lista.length; i += 20) {
    const r = await Promise.allSettled(lista.slice(i, i + 20).map(({ id, motivo }) => db.runTransaction(async (tx) => {
      const ref = col.procesos.doc(id);
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get('estadoInterno') !== 'nuevo') return false;
      tx.update(ref, {
        estadoInterno: 'vencido',
        archivado: { fecha: new Date(), motivo },
        historial: FieldValue.arrayUnion({ fecha: new Date(), de: 'nuevo', a: 'vencido', por: 'sistema', motivo }),
        actualizado: FieldValue.serverTimestamp(),
      });
      return true;
    })));
    archivados += r.filter((x) => x.status === 'fulfilled' && x.value).length;
  }
  return archivados;
}

export async function conteoPorEstado() {
  const pares = await Promise.all(ESTADOS_INTERNOS.map(async (e) => {
    const r = await col.procesos.where('estadoInterno', '==', e).count().get();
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

/** Para las revisiones de cada hora que no encontraron nada: no llenan el historial. */
export async function borrarEjecucion(id) {
  await col.ejecuciones.doc(id).delete();
}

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
