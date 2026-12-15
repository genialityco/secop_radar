// Reglas de la vigilancia diaria: clasificar por línea, filtrar, puntuar de 0 a 100 y
// detectar plazos cortos. Son funciones puras: no leen la base ni llaman a SECOP.
import {
  diaColombia, fechaColombia, fechaUtc, habilesEntre, pesosCompletos,
} from '@secop/shared';
import { contiene, plegar } from './scoring.js';

const ESTADOS_ABIERTOS = ['Publicado', 'Abierto'];
const ESTADOS_BORRADOR = ['Borrador', 'En aprobación', 'Aprobado'];

// ---------- Un proceso, varias filas ----------
/**
 * SECOP abre una fila (CO1.REQ…) por cada fase del mismo proceso (CO1.BDOS…): observaciones,
 * manifestación de interés, ofertas. La fase anterior queda en "Evaluación" aunque el proceso
 * siga abierto. Aquí se unen: manda la fila publicada más reciente.
 */
export function unirFases(filas) {
  if (filas.length === 1) return { ...filas[0], publicadoInicial: filas[0].publicado, fases: 1 };
  const publicadas = filas.filter((f) => !ESTADOS_BORRADOR.includes(f.estado));
  const orden = (publicadas.length ? publicadas : [...filas])
    .sort((a, b) => String(b.publicado || '').localeCompare(String(a.publicado || '')) || String(b.id).localeCompare(String(a.id)));
  const actual = orden[0];
  const maximo = (k) => {
    const v = filas.map((f) => f[k]).filter((x) => x !== null && x !== undefined);
    return v.length ? Math.max(...v) : null;
  };
  return {
    ...actual,
    url: actual.url || orden.find((f) => f.url)?.url || '',
    publicadoInicial: orden.map((f) => f.publicado).filter(Boolean).sort()[0] || null,
    manifestaciones: maximo('manifestaciones'),
    respuestas: maximo('respuestas'),
    visualizaciones: maximo('visualizaciones'),
    fases: filas.length,
  };
}

/** Agrupa filas normalizadas por portafolio (o por id si no lo traen) → Map clave → proceso unido. */
export function agruparFases(filas) {
  const grupos = new Map();
  for (const f of filas) {
    const clave = f.portafolio || f.id;
    const g = grupos.get(clave);
    if (g) g.push(f); else grupos.set(clave, [f]);
  }
  return new Map([...grupos].map(([clave, g]) => [clave, unirFases(g)]));
}

// ---------- Clasificación ----------
/** Un código de clase (85101500) cubre sus productos (85101501…); uno de producto, solo a sí mismo. */
const prefijoCodigo = (codigo) => (codigo.length === 8 ? codigo.replace(/(00)+$/, '') : codigo);

/**
 * Entra a una línea por código UNSPSC o por palabra clave; sale de ella si tiene una palabra de exclusión.
 * Devuelve { lineas: [{ id, por }], excluidas: [{ id, palabra }] }.
 */
export function clasificar(p, lineas) {
  const texto = `${plegar(p.nombre)} ${plegar(p.descripcion)}`;
  const salida = { lineas: [], excluidas: [] };
  for (const l of lineas) {
    if (!l.activo) continue;
    const por = [
      ...l.palabras.filter((x) => contiene(texto, x)),
      ...l.codigos.filter((c) => (p.codigos || []).some((x) => x.startsWith(prefijoCodigo(c)))),
    ];
    if (!por.length) continue;
    const palabra = l.exclusiones.find((x) => contiene(texto, x));
    if (palabra) salida.excluidas.push({ id: l.id, palabra });
    else salida.lineas.push({ id: l.id, por: por.slice(0, 8) });
  }
  return salida;
}

/** Por qué no llega al tablero, o null si cumple los filtros de la sección 4.2. */
export function motivoFuera(p, { lineas, excluidas }, cfg, ahora = Date.now()) {
  if (!lineas.length) {
    if (!excluidas.length) return 'Ya no coincide con ninguna línea';
    const nombre = cfg.lineas.find((l) => l.id === excluidas[0].id)?.nombre || excluidas[0].id;
    return `Palabra de exclusión «${excluidas[0].palabra}» (${nombre})`;
  }
  if (p.adjudicado) return 'Ya adjudicado';
  if (!ESTADOS_ABIERTOS.includes(p.estado)) return `Estado «${p.estado || 'sin definir'}» en SECOP`;
  if (p.apertura === 'Cerrado') return 'Cerrado en SECOP';
  // Régimen especial sin ofertas y contratación directa nunca la traen: no reciben propuestas.
  if (!p.cierre) return 'No recibe ofertas (sin fecha de cierre)';
  if (fechaColombia(p.cierre).getTime() <= ahora) return 'Ya cerró';
  if ((p.precioBase || 0) < cfg.valorMinimo) return p.precioBase ? 'Valor por debajo del mínimo' : 'Sin valor (sondeo)';
  return null;
}

// ---------- Plazos ----------
/** Días hábiles que dio la entidad entre la primera publicación y el cierre; null si falta una fecha. */
export function diasOtorgados(p) {
  const publicado = p.publicadoInicial || p.publicado;
  if (!publicado || !p.cierre) return null;
  return habilesEntre(diaColombia(fechaUtc(publicado)), diaColombia(fechaColombia(p.cierre)));
}

/** Días hábiles desde hoy hasta el cierre; null sin fecha, -1 si ya cerró. */
export function diasParaCierre(p, ahora = Date.now()) {
  const cierre = fechaColombia(p.cierre);
  if (!cierre) return null;
  return cierre.getTime() <= ahora ? -1 : habilesEntre(diaColombia(ahora), diaColombia(cierre));
}

// ---------- Puntaje ----------
const acotar = (x) => Math.min(1, Math.max(0, x));
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

/** Puntaje de 0 a 100 con el detalle por factor (la suma del detalle es el total). */
export function puntuar(p, cfg, ahora = Date.now()) {
  const suma = Object.values(cfg.pesos).reduce((s, x) => s + x, 0);
  const dias = diasParaCierre(p, ahora);
  const interesados = [p.manifestaciones, p.respuestas].filter((x) => x !== null && x !== undefined);
  const enCompetencia = interesados.length ? Math.max(...interesados) : null;
  const valor = p.precioBase || 0;
  const lineas = (p.lineas || []).map((x) => cfg.lineas.find((l) => l.id === x.id)).filter(Boolean);
  const lineaMayor = lineas.sort((a, b) => b.peso - a.peso)[0];

  const factores = [
    ['dias', 'Días para ofertar', dias === null ? 0.5 : acotar(dias / cfg.plazoMaximoDias),
      dias === null ? 'sin fecha de cierre: neutro' : dias < 0 ? 'ya cerró' : plural(dias, 'día hábil', 'días hábiles')],
    ['competencia', 'Competencia', enCompetencia === null ? 0.5 : 1 - acotar(enCompetencia / cfg.competenciaMaxima),
      enCompetencia === null ? 'sin datos: neutro' : plural(enCompetencia, 'interesado u oferta', 'interesados u ofertas')],
    ['valor', 'Valor', valor <= 0 ? 0 : acotar(Math.log(valor / Math.max(cfg.valorMinimo, 1)) / Math.log(cfg.valorMaximo / Math.max(cfg.valorMinimo, 1))),
      pesosCompletos(p.precioBase)],
    ['linea', 'Peso de la línea', lineaMayor ? lineaMayor.peso / 10 : 0,
      lineaMayor ? `${lineaMayor.nombre}: ${lineaMayor.peso} de 10` : 'sin línea'],
  ];
  const detalle = factores.map(([id, nombre, fraccion, texto]) => {
    const maximo = Math.round((cfg.pesos[id] / suma) * 100);
    return { id, nombre, puntos: Math.round(fraccion * maximo), maximo, texto };
  });
  let total = Math.min(100, detalle.reduce((s, f) => s + f.puntos, 0));
  if (cfg.departamentosPreferidos.includes(p.departamento)) {
    const puntos = Math.min(100 - total, cfg.bonoDepartamento);
    detalle.push({ id: 'departamento', nombre: 'Departamento preferido', puntos, maximo: cfg.bonoDepartamento, texto: p.departamento });
    total += puntos;
  }
  return { puntaje: total, detallePuntaje: detalle };
}

/** Lo que depende del día y de la configuración: se calcula al leer, no se guarda. */
export function enriquecer(p, cfg, ahora = Date.now()) {
  const otorgados = diasOtorgados(p);
  const diasCierre = diasParaCierre(p, ahora);
  return {
    ...p,
    ...puntuar(p, cfg, ahora),
    diasCierre,
    abierto: !p.motivoFuera && diasCierre !== null && diasCierre >= 0,
    // Mientras no cierre, un documento llamado "contrato" o una fase anterior en evaluación no dicen nada.
    avance: diasCierre !== null && diasCierre >= 0 ? null : p.avance || null,
    diasOtorgados: otorgados,
    plazoCorto: otorgados !== null && otorgados <= cfg.plazoCortoDias,
  };
}

/** ¿Cierra dentro de las próximas `horas`? */
export const cierraEn = (p, horas, ahora = Date.now()) => {
  const ms = (fechaColombia(p.cierre)?.getTime() ?? 0) - ahora;
  return ms > 0 && ms <= horas * 3_600_000;
};

// ---------- Cambios (adendas) ----------
const CAMPOS_VIGILADOS = { cierre: 'Cierre', estado: 'Estado', fase: 'Fase', precioBase: 'Valor' };
/** Diferencias relevantes entre lo guardado y lo que trae SECOP ahora. */
export function detectarCambios(antes, despues) {
  return Object.keys(CAMPOS_VIGILADOS)
    .filter((k) => antes[k] !== undefined && (antes[k] ?? '') !== (despues[k] ?? '') && (antes[k] || despues[k]))
    .map((k) => ({ campo: CAMPOS_VIGILADOS[k], antes: antes[k] ?? null, despues: despues[k] ?? null }));
}
