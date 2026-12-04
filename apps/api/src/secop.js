// Cliente de los datos abiertos de SECOP II (datos.gov.co, API Socrata/SODA).
// Dataset "SECOP II - Procesos de Contratación": https://www.datos.gov.co/d/p6dx-8zbt
import { enlaceDirectoSecop } from '@secop/shared';
import { evaluar, patronLike } from './scoring.js';
import { verificarAvance } from './avance.js';

export const DATASET_PROCESOS = 'https://www.datos.gov.co/resource/p6dx-8zbt.json';
const DATASET = DATASET_PROCESOS;
// Tope de procesos a verificar contra documentos por búsqueda (los de mayor puntaje).
const MAX_VERIFICAR = 800;
const POR_PAGINA = 1000;
const MAX_PAGINAS = 5;

const ESTADOS_ABIERTOS = ['Publicado', 'Abierto'];

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const fechaSoql = (d) => d.toISOString().slice(0, 19);

export async function consultar(params, dataset = DATASET) {
  const url = new URL(dataset);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const headers = { Accept: 'application/json' };
  if (process.env.SOCRATA_APP_TOKEN) headers['X-App-Token'] = process.env.SOCRATA_APP_TOKEN;

  let ultimoError;
  for (let intento = 0; intento < 3; intento++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
      if (r.ok) return r.json();
      const cuerpo = await r.text();
      ultimoError = new Error(`datos.gov.co respondió ${r.status}: ${cuerpo.slice(0, 300)}`);
      if (r.status < 500 && r.status !== 429) break; // error de la consulta: no reintentar
    } catch (e) {
      ultimoError = e;
    }
    await new Promise((res) => setTimeout(res, 1500 * (intento + 1)));
  }
  throw ultimoError;
}

const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
const limpio = (v) => (!v || /^no definido$|^no aplica$/i.test(v) ? '' : v);

/** Convierte una fila cruda del dataset en un objeto más manejable. */
export function normalizar(f) {
  return {
    id: f.id_del_proceso,
    // Varias filas (CO1.REQ…) pueden ser del mismo proceso (CO1.BDOS…): con él se cruzan los documentos.
    portafolio: f.id_del_portafolio || '',
    referencia: f.referencia_del_proceso || '',
    entidad: f.entidad || '',
    nitEntidad: f.nit_entidad || '',
    departamento: limpio(f.departamento_entidad),
    ciudad: limpio(f.ciudad_entidad),
    orden: f.ordenentidad || '',
    nombre: f.nombre_del_procedimiento || '',
    descripcion: f.descripci_n_del_procedimiento || '',
    fase: f.fase || '',
    estado: f.estado_del_procedimiento || '',
    modalidad: f.modalidad_de_contratacion || '',
    justificacion: f.justificaci_n_modalidad_de || '',
    tipoContrato: f.tipo_de_contrato || '',
    precioBase: num(f.precio_base),
    duracion: f.duracion ? `${f.duracion} ${f.unidad_de_duracion || ''}`.trim() : '',
    publicado: f.fecha_de_publicacion_del || null,
    ultimaPublicacion: f.fecha_de_ultima_publicaci || null,
    // Fecha de recepción de ofertas (no siempre viene diligenciada).
    cierre: f.fecha_de_recepcion_de || null,
    aperturaOfertas: f.fecha_de_apertura_de_respuesta || null,
    categoria: limpio(f.codigo_principal_de_categoria) === 'UNSPECIFIED' ? '' : limpio(f.codigo_principal_de_categoria),
    unidad: limpio(f.nombre_de_la_unidad_de),
    manifestaciones: num(f.proveedores_que_manifestaron) || 0,
    respuestas: num(f.respuestas_al_procedimiento) || 0,
    // Vacío mientras datos.gov.co solo trae la página de inicio de sesión (ver enlaceSecop).
    url: enlaceDirectoSecop(f.urlproceso?.url),
  };
}

function filtrosBase({ dias, desde, hasta, soloAbiertos, modalidades, departamentos, valorMin, valorMax }) {
  const partes = [];
  const inicio = desde ? new Date(desde) : new Date(Date.now() - (dias || 7) * 86_400_000);
  partes.push(`fecha_de_publicacion_del >= ${q(fechaSoql(inicio))}`);
  if (hasta) partes.push(`fecha_de_publicacion_del <= ${q(fechaSoql(new Date(`${hasta}T23:59:59`)))}`);
  if (soloAbiertos) partes.push(`estado_del_procedimiento in (${ESTADOS_ABIERTOS.map(q).join(', ')})`);
  if (modalidades?.length) partes.push(`modalidad_de_contratacion in (${modalidades.map(q).join(', ')})`);
  if (departamentos?.length) partes.push(`departamento_entidad in (${departamentos.map(q).join(', ')})`);
  if (valorMin) partes.push(`precio_base >= ${Number(valorMin)}`);
  if (valorMax) partes.push(`precio_base <= ${Number(valorMax)}`);
  return partes;
}

function condicionPalabras(palabras, { soloNombre = false } = {}) {
  const campos = soloNombre
    ? ['nombre_del_procedimiento']
    : ['nombre_del_procedimiento', 'descripci_n_del_procedimiento'];
  const ors = [];
  for (const p of palabras) {
    if (!p?.trim()) continue;
    const patron = patronLike(p); // ya escapa comillas simples
    for (const c of campos) ors.push(`upper(${c}) like '${patron}'`);
  }
  return ors.length ? `(${ors.join(' OR ')})` : null;
}

async function traerTodo(where) {
  const filas = [];
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const lote = await consultar({
      $where: where,
      $order: 'fecha_de_publicacion_del DESC, id_del_proceso',
      $limit: POR_PAGINA,
      $offset: pagina * POR_PAGINA,
    });
    filas.push(...lote);
    if (lote.length < POR_PAGINA) return { filas, truncado: false };
  }
  return { filas, truncado: true };
}

/**
 * Busca procesos y los puntúa.
 * opciones: { dias, desde, hasta, soloAbiertos, modalidades, departamentos, valorMin, valorMax,
 *             perfilesIds (subconjunto de perfiles), texto (búsqueda libre), incluirExcluidos,
 *             puntajeMinimo (antes de verificar documentos) }
 * Con soloAbiertos (por defecto) se quitan los que ya tienen adjudicación, evaluación o
 * cancelación, aunque SECOP los siga mostrando como "Publicado" (ver avance.js).
 */
export async function buscarProcesos(ajustes, opciones = {}) {
  const base = filtrosBase({
    soloAbiertos: true,
    modalidades: ajustes.modalidades,
    departamentos: ajustes.departamentos,
    ...opciones,
  });

  const perfiles = (ajustes.perfiles || []).filter(
    (p) => p.activo && (!opciones.perfilesIds?.length || opciones.perfilesIds.includes(p.id)),
  );

  // Una consulta por perfil (consultas más cortas y se pueden hacer en paralelo).
  const grupos = [];
  if (opciones.texto?.trim()) {
    const terminos = opciones.texto.split(',').map((t) => t.trim()).filter(Boolean);
    grupos.push(condicionPalabras(terminos));
  } else {
    for (const p of perfiles) {
      const c = condicionPalabras(p.palabras);
      if (c) grupos.push(c);
    }
  }
  if (!grupos.length) return { resultados: [], truncado: false, consultados: 0 };

  const respuestas = await Promise.all(grupos.map((g) => traerTodo([...base, g].join(' AND '))));

  const porId = new Map();
  let truncado = false;
  for (const { filas, truncado: t } of respuestas) {
    truncado ||= t;
    for (const f of filas) if (f.id_del_proceso && !porId.has(f.id_del_proceso)) porId.set(f.id_del_proceso, f);
  }

  const ajustesEval = opciones.texto?.trim()
    ? { ...ajustes, perfiles: [{ id: 'libre', nombre: 'Búsqueda libre', peso: 3, activo: true, palabras: opciones.texto.split(',').map((t) => t.trim()) }, ...ajustes.perfiles] }
    : { ...ajustes, perfiles };

  let resultados = [];
  for (const fila of porId.values()) {
    const p = normalizar(fila);
    const ev = evaluar(p, ajustesEval);
    if (!ev.perfiles.length) continue; // coincidencia gruesa del LIKE que no pasa el filtro fino
    if (ev.excluidoPor && !opciones.incluirExcluidos) continue;
    if (opciones.puntajeMinimo && ev.puntaje < opciones.puntajeMinimo) continue;
    resultados.push({ ...p, ...ev });
  }

  resultados.sort((a, b) => b.puntaje - a.puntaje || String(b.publicado).localeCompare(String(a.publicado)));

  // ¿Siguen disponibles? (adjudicación / evaluación en otras filas o en los documentos)
  const sinVerificar = Math.max(0, resultados.length - MAX_VERIFICAR);
  const { avance, errores } = await verificarAvance(resultados.slice(0, MAX_VERIFICAR));
  for (const p of resultados) p.avance = avance.get(p.id) || null;
  const soloAbiertos = opciones.soloAbiertos !== false;
  const descartadosPorAvance = soloAbiertos ? resultados.filter((p) => p.avance).length : 0;
  if (soloAbiertos) resultados = resultados.filter((p) => !p.avance);
  if (errores.length) console.warn('[avance]', errores.join(' | '));

  return {
    resultados,
    truncado,
    consultados: porId.size,
    descartadosPorAvance,
    sinVerificar,
    avisoAvance: errores.length ? 'No se pudo verificar en SECOP si algunos procesos ya fueron adjudicados.' : null,
  };
}

/** Panorama agregado: cuántos procesos con ciertas palabras en el nombre, por modalidad y departamento. */
export async function panorama({ palabras, desde, hasta, soloAbiertos = false }) {
  const where = [
    ...filtrosBase({ desde, hasta, soloAbiertos }),
    condicionPalabras(palabras, { soloNombre: true }),
  ].filter(Boolean).join(' AND ');

  const [porModalidad, porDepartamento, ultimaActualizacion] = await Promise.all([
    consultar({
      $select: 'modalidad_de_contratacion AS modalidad, count(*) AS n, sum(precio_base) AS valor',
      $where: where,
      $group: 'modalidad_de_contratacion',
      $order: 'n DESC',
    }),
    consultar({
      $select: 'departamento_entidad AS departamento, count(*) AS n',
      $where: where,
      $group: 'departamento_entidad',
      $order: 'n DESC',
      $limit: 12,
    }),
    consultar({ $select: 'max(fecha_de_publicacion_del) AS ultima' }).catch(() => [{}]),
  ]);

  const total = porModalidad.reduce((s, r) => s + Number(r.n), 0);
  return {
    total,
    porModalidad: porModalidad.map((r) => ({ modalidad: r.modalidad || 'Sin modalidad', n: Number(r.n), valor: Number(r.valor || 0) })),
    porDepartamento: porDepartamento.map((r) => ({ departamento: r.departamento || 'Sin dato', n: Number(r.n) })),
    ultimaPublicacionEnDataset: ultimaActualizacion?.[0]?.ultima || null,
  };
}

export async function ultimaPublicacion() {
  const r = await consultar({ $select: 'max(fecha_de_publicacion_del) AS ultima' });
  return r?.[0]?.ultima || null;
}
