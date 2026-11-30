// ¿El proceso sigue disponible? En el dataset de procesos muchas filas siguen como
// "Publicado / adjudicado: No" aunque la entidad ya subió la resolución de adjudicación,
// la aceptación de la oferta o el acta de inicio. Aquí se cruza cada portafolio
// (CO1.BDOS…) con:
//   1. Las demás filas del mismo portafolio en "SECOP II - Procesos" (p6dx-8zbt):
//      adjudicado = 'Si', o estado Seleccionado / Evaluación / Cancelado…
//   2. Los archivos que subió la entidad en "SECOP II - Archivos Descarga" (dmgg-8hin
//      para 2026; con SECOP_ARCHIVOS_DATASETS se agregan otros años separados por coma).
import { consultar, DATASET_PROCESOS } from './secop.js';
import { plegar } from './scoring.js';

const datasetsArchivos = () => (process.env.SECOP_ARCHIVOS_DATASETS || 'dmgg-8hin')
  .split(',').map((s) => s.trim()).filter(Boolean)
  .map((id) => `https://www.datos.gov.co/resource/${id}.json`);

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const LOTE = 60; // portafolios por consulta (la URL no puede crecer demasiado)
const PARALELO = 4;

// ---------- Clasificación de documentos por nombre ----------
// Se compara sin tildes, en minúsculas y con _ . - como espacios.
const normalizarNombre = (n) => plegar(n).replace(/[_.\-()[\]]+/g, ' ').replace(/\s+/g, ' ');

// Plantillas y documentos previos que mencionan estas palabras sin que haya pasado nada.
const NO_CUENTA = /\b(minuta|proyecto de|borrador|modelo|plantilla|formato|anexo|estudios? previos?|estudios? (de|del) (mercado|sector)|pliego|terminos|condiciones|invitacion|convocatoria|cronograma|criterios|factores|matriz|metodologia|analisis del sector|solicitud de cotizacion|cotizacion|cdp|disponibilidad)\b/;

const ADJUDICACION = [
  [/\badjudic/, 'adjudicación'],
  [/\bdesiert/, 'declarado desierto'],
  [/\baceptacion\b/, 'aceptación de oferta'],
  [/\bacta (de )?inicio\b/, 'acta de inicio'],
  [/\bregistro presupuestal\b/, 'registro presupuestal'],
  [/\bacta (de )?recibi/, 'acta de recibido'],
  [/\bcontrato\b/, 'contrato'],
];
const EVALUACION = [
  [/evaluacion/, 'evaluación'], // también "InformeEvaluacion" (palabras pegadas)
  [/\bverificacion (de )?(requisitos|habilitantes|ofertas|propuestas)\b/, 'verificación de ofertas'],
  [/\bacta (de )?cierre\b/, 'acta de cierre'],
  [/\bcierre del proceso\b/, 'cierre del proceso'],
  [/\bapertura de (las )?(ofertas|propuestas)\b/, 'apertura de ofertas'],
  [/\bconsolidado\b/, 'consolidado de ofertas'],
];

/** 'adjudicado' | 'evaluacion' | null, con la razón legible. */
export function clasificarDocumento(nombre) {
  const n = normalizarNombre(nombre);
  if (!n || NO_CUENTA.test(n)) return null;
  for (const [re, razon] of ADJUDICACION) if (re.test(n)) return { estado: 'adjudicado', razon };
  for (const [re, razon] of EVALUACION) if (re.test(n)) return { estado: 'evaluacion', razon };
  return null;
}

// Filtro grueso en el servidor de datos.gov.co (el fino es clasificarDocumento).
const LIKE_DOCUMENTOS = ['ADJUDIC', 'DESIERT', 'ACEPTACI', 'INICIO', 'PRESUPUESTAL', 'RECIBI', 'CONTRATO',
  'EVALUACI', 'VERIFICACI', 'CIERRE', 'APERTURA', 'CONSOLIDADO']
  .map((p) => `upper(nombre_archivo) like '%${p}%'`).join(' OR ');

// ---------- Estados de SECOP ----------
const ESTADO_POR_PROCEDIMIENTO = {
  Seleccionado: 'adjudicado',
  Adjudicado: 'adjudicado',
  Evaluación: 'evaluacion',
  Cancelado: 'cancelado',
  Suspendido: 'suspendido',
  Desierto: 'adjudicado',
};
const PRIORIDAD = { cancelado: 4, adjudicado: 3, suspendido: 2, evaluacion: 1 };
const mejor = (a, b) => (!a ? b : !b ? a : (PRIORIDAD[b.estado] > PRIORIDAD[a.estado] ? b : a));

async function enLotes(lista, fn) {
  const lotes = [];
  for (let i = 0; i < lista.length; i += LOTE) lotes.push(lista.slice(i, i + LOTE));
  const salida = [];
  for (let i = 0; i < lotes.length; i += PARALELO) {
    salida.push(...(await Promise.all(lotes.slice(i, i + PARALELO).map(fn))).flat());
  }
  return salida;
}

/** Para procesos guardados antes de tener el portafolio: lo busca por id del proceso. */
async function portafoliosPorId(ids) {
  const filas = await enLotes(ids, (lote) => consultar({
    $select: 'id_del_proceso, id_del_portafolio',
    $where: `id_del_proceso in (${lote.map(q).join(', ')})`,
    $limit: 5000,
  }, DATASET_PROCESOS));
  return new Map(filas.map((f) => [f.id_del_proceso, f.id_del_portafolio]));
}

/**
 * procesos: [{ id, portafolio? }]. Devuelve Map id → avance, solo para los que ya no
 * están disponibles: { estado: 'adjudicado'|'evaluacion'|'cancelado'|'suspendido',
 * razon, fuente: 'secop'|'documentos', proveedor?, valor?, fecha?, documentos: [] }.
 * Si una fuente falla se devuelve lo que se pudo verificar y el error en `errores`.
 */
export async function verificarAvance(procesos) {
  const errores = [];
  const resultado = new Map();
  if (!procesos.length) return { avance: resultado, errores };

  const sinPortafolio = procesos.filter((p) => !p.portafolio).map((p) => p.id);
  const portafolioDe = new Map(procesos.filter((p) => p.portafolio).map((p) => [p.id, p.portafolio]));
  if (sinPortafolio.length) {
    try {
      for (const [id, port] of await portafoliosPorId(sinPortafolio)) if (port) portafolioDe.set(id, port);
    } catch (e) { errores.push(`portafolios: ${e.message}`); }
  }
  const portafolios = [...new Set(portafolioDe.values())];
  if (!portafolios.length) return { avance: resultado, errores };

  const porPortafolio = new Map();
  const anotar = (port, a) => porPortafolio.set(port, mejor(porPortafolio.get(port), a));

  // 1. Las filas del portafolio en el dataset de procesos
  try {
    const filas = await enLotes(portafolios, (lote) => consultar({
      $select: 'id_del_portafolio, estado_del_procedimiento, adjudicado, fecha_adjudicacion, nombre_del_proveedor, valor_total_adjudicacion',
      $where: `id_del_portafolio in (${lote.map(q).join(', ')})`,
      $limit: 5000,
    }, DATASET_PROCESOS));
    for (const f of filas) {
      const estado = f.adjudicado === 'Si' ? 'adjudicado' : ESTADO_POR_PROCEDIMIENTO[f.estado_del_procedimiento];
      if (!estado) continue;
      const proveedor = f.nombre_del_proveedor && !/^no definido$/i.test(f.nombre_del_proveedor) ? f.nombre_del_proveedor : '';
      anotar(f.id_del_portafolio, {
        estado,
        razon: f.adjudicado === 'Si' ? 'adjudicado en SECOP' : `estado "${f.estado_del_procedimiento}" en SECOP`,
        fuente: 'secop',
        proveedor,
        valor: Number(f.valor_total_adjudicacion) || null,
        fecha: f.fecha_adjudicacion || null,
        documentos: [],
      });
    }
  } catch (e) { errores.push(`procesos: ${e.message}`); }

  // 2. Los documentos que subió la entidad
  const docsPorPortafolio = new Map();
  for (const dataset of datasetsArchivos()) {
    try {
      const docs = await enLotes(portafolios, (lote) => consultar({
        $select: 'proceso, nombre_archivo, fecha_carga, url_descarga_documento',
        $where: `proceso in (${lote.map(q).join(', ')}) AND (${LIKE_DOCUMENTOS})`,
        $limit: 10000,
      }, dataset));
      for (const d of docs) {
        const c = clasificarDocumento(d.nombre_archivo);
        if (!c) continue;
        const lista = docsPorPortafolio.get(d.proceso) || [];
        lista.push({ nombre: d.nombre_archivo, fecha: d.fecha_carga || null, url: d.url_descarga_documento?.url || '', ...c });
        docsPorPortafolio.set(d.proceso, lista);
      }
    } catch (e) { errores.push(`archivos: ${e.message}`); }
  }
  for (const [port, docs] of docsPorPortafolio) {
    docs.sort((a, b) => (PRIORIDAD[b.estado] - PRIORIDAD[a.estado]) || String(b.fecha).localeCompare(String(a.fecha)));
    const principal = docs[0];
    const previo = porPortafolio.get(port);
    const documentos = docs.slice(0, 5).map(({ nombre, fecha, url }) => ({ nombre, fecha, url }));
    if (previo && PRIORIDAD[previo.estado] >= PRIORIDAD[principal.estado]) {
      previo.documentos = documentos; // SECOP ya lo dice: los documentos son el respaldo
    } else {
      anotar(port, {
        ...(previo || {}),
        estado: principal.estado,
        razon: `documento de ${principal.razon}`,
        fuente: 'documentos',
        documentos,
      });
    }
  }

  for (const [id, port] of portafolioDe) {
    const a = porPortafolio.get(port);
    if (a) resultado.set(id, { ...a, verificado: new Date().toISOString() });
  }
  return { avance: resultado, errores };
}

const ETIQUETAS = {
  adjudicado: 'Ya adjudicado',
  evaluacion: 'En evaluación (ofertas cerradas)',
  cancelado: 'Cancelado',
  suspendido: 'Suspendido',
};
export const etiquetaAvance = (a) => ETIQUETAS[a?.estado] || '';
