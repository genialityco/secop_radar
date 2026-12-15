// Cliente de los datos abiertos de SECOP II (datos.gov.co, API Socrata/SODA).
// Dataset "SECOP II - Procesos de Contratación": https://www.datos.gov.co/d/p6dx-8zbt
import { enlaceDirectoSecop } from '@secop/shared';
import { patronLike } from './scoring.js';
import { agruparFases, clasificar, enriquecer, motivoFuera } from './vigilancia.js';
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
/** "V1.80111500" y "V180111500" → "80111500" */
const codigosUnspsc = (f) => [...new Set([f.codigo_principal_de_categoria, ...String(f.categorias_adicionales || '').split(',')]
  .map((c) => String(c || '').trim().replace(/^V1\.?/i, '')).filter((c) => /^\d{8}$/.test(c)))];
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
    codigos: codigosUnspsc(f),
    apertura: f.estado_de_apertura_del_proceso || '',
    adjudicado: f.adjudicado === 'Si',
    unidad: limpio(f.nombre_de_la_unidad_de),
    // null = el dato no vino (el factor competencia queda neutro)
    manifestaciones: num(f.proveedores_que_manifestaron),
    respuestas: num(f.respuestas_al_procedimiento),
    visualizaciones: num(f.visualizaciones_del),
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

// ---------- Consulta diaria ----------
const CAMPOS = [
  'id_del_proceso', 'id_del_portafolio', 'referencia_del_proceso', 'entidad', 'nit_entidad', 'departamento_entidad', 'ciudad_entidad',
  'ordenentidad', 'nombre_del_procedimiento', 'descripci_n_del_procedimiento', 'fase', 'estado_del_procedimiento',
  'estado_de_apertura_del_proceso', 'modalidad_de_contratacion', 'justificaci_n_modalidad_de', 'tipo_de_contrato', 'precio_base',
  'duracion', 'unidad_de_duracion', 'fecha_de_publicacion_del', 'fecha_de_ultima_publicaci', 'fecha_de_recepcion_de',
  'fecha_de_apertura_de_respuesta', 'codigo_principal_de_categoria', 'categorias_adicionales', 'nombre_de_la_unidad_de',
  'visualizaciones_del', 'proveedores_que_manifestaron', 'respuestas_al_procedimiento', 'adjudicado', 'urlproceso',
].join(', ');
const LOTE_VENTANA = 5000;
const MAX_LOTES = 40;

/**
 * Recorre lo publicado desde `desde` y todo lo que aún no cierra, sin importar cuándo se publicó
 * (así un atraso de datos.gov.co no deja por fuera procesos abiertos). Entrega las filas por
 * lotes para no tener decenas de miles en memoria. Devuelve cuántas filas revisó.
 */
export async function recorrerVentana({ desde, ahora = Date.now() }, alRecibir) {
  const ahoraColombia = new Date(ahora - 5 * 3_600_000).toISOString().slice(0, 19);
  const where = `fecha_de_publicacion_del >= ${q(fechaSoql(desde))} OR fecha_de_recepcion_de >= ${q(ahoraColombia)}`;
  let total = 0;
  for (let i = 0; i < MAX_LOTES; i++) {
    const lote = await consultar({ $select: CAMPOS, $where: where, $order: ':id', $limit: LOTE_VENTANA, $offset: i * LOTE_VENTANA });
    total += lote.length;
    alRecibir(lote.filter((f) => f.id_del_proceso).map(normalizar));
    if (lote.length < LOTE_VENTANA) return total;
  }
  throw new Error(`La consulta superó ${MAX_LOTES * LOTE_VENTANA} procesos: reduzca los días hacia atrás`);
}

/** Todas las filas (fases) de cada portafolio, o las filas con esos ids. */
export async function traerPor(campo, valores) {
  const columna = { portafolio: 'id_del_portafolio', id: 'id_del_proceso' }[campo];
  const unicos = [...new Set(valores.filter(Boolean))];
  const filas = [];
  for (let i = 0; i < unicos.length; i += 240) {
    const lotes = [0, 60, 120, 180].map((k) => unicos.slice(i + k, i + k + 60)).filter((l) => l.length);
    const r = await Promise.all(lotes.map((l) => consultar({
      $select: CAMPOS, $where: `${columna} in (${l.map(q).join(', ')})`, $limit: 5000,
    })));
    filas.push(...r.flat().map(normalizar));
  }
  return filas;
}

/** Cuándo cargó datos.gov.co el conjunto y cuál es el proceso más reciente que trae. */
export async function estadoDataset() {
  const [meta, ultima] = await Promise.all([
    fetch(DATASET.replace('/resource/', '/api/views/'), { signal: AbortSignal.timeout(30_000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ultimaPublicacion(),
  ]);
  return {
    actualizado: meta?.rowsUpdatedAt ? new Date(meta.rowsUpdatedAt * 1000).toISOString() : null,
    ultimaPublicacion: ultima,
  };
}

// ---------- Pestaña Buscar ----------
const condicionCodigos = (codigos) => codigos.flatMap((c) => {
  const prefijo = c.replace(/(00)+$/, '');
  return [`codigo_principal_de_categoria like 'V1.${prefijo}%'`, `categorias_adicionales like '%V1${prefijo}%'`];
});

/**
 * Búsqueda libre o por líneas, con las mismas reglas y puntaje del tablero.
 * opciones: { dias, desde, hasta, soloAbiertos, modalidades, departamentos, valorMin, valorMax, lineasIds, texto, incluirFuera }
 */
export async function buscarProcesos({ vigilancia: cfg }, opciones = {}) {
  const base = filtrosBase({ soloAbiertos: true, ...opciones });
  const texto = opciones.texto?.trim();
  const lineas = cfg.lineas.filter((l) => l.activo && (!opciones.lineasIds?.length || opciones.lineasIds.includes(l.id)));
  const grupos = texto
    ? [condicionPalabras(texto.split(','))]
    : lineas.map((l) => {
      const partes = [condicionPalabras(l.palabras), ...condicionCodigos(l.codigos)].filter(Boolean);
      return partes.length ? `(${partes.join(' OR ')})` : null;
    });
  const consultas = grupos.filter(Boolean);
  if (!consultas.length) return { resultados: [], truncado: false, consultados: 0, ocultos: 0 };

  const respuestas = await Promise.all(consultas.map((g) => traerTodo([...base, g].join(' AND '))));
  const porId = new Map(respuestas.flatMap((r) => r.filas).filter((f) => f.id_del_proceso).map((f) => [f.id_del_proceso, f]));

  const ahora = Date.now();
  let ocultos = 0;
  const resultados = [];
  for (const p of agruparFases([...porId.values()].map(normalizar)).values()) {
    const c = clasificar(p, texto ? cfg.lineas : lineas);
    if (!texto && !c.lineas.length && !c.excluidas.length) continue; // coincidencia gruesa del LIKE
    // En la búsqueda libre no importa que no sea de una línea nuestra.
    const fuera = texto && !c.lineas.length && !c.excluidas.length ? null : motivoFuera(p, c, cfg, ahora);
    if (fuera && !opciones.incluirFuera) { ocultos++; continue; }
    resultados.push(enriquecer({ ...p, lineas: c.lineas, motivoFuera: fuera }, cfg, ahora));
  }
  resultados.sort((a, b) => b.puntaje - a.puntaje || String(b.publicado).localeCompare(String(a.publicado)));

  // Los que no traen fecha de cierre pueden estar ya adjudicados aunque digan "Publicado".
  const { avance } = await verificarAvance(resultados.filter((p) => !p.cierre).slice(0, MAX_VERIFICAR));
  for (const p of resultados) p.avance = avance.get(p.id) || null;

  return { resultados, truncado: respuestas.some((r) => r.truncado), consultados: porId.size, ocultos };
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
