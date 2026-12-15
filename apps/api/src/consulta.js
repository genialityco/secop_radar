// Consulta diaria: trae lo de SECOP, lo clasifica, filtra y guarda. No avisa a nadie (ver aviso.js).
import {
  diaColombia, ESTADOS_EN_CURSO, fechaColombia, fechaUtc,
} from '@secop/shared';
import { verificarAvance } from './avance.js';
import { estadoDataset, recorrerVentana, traerPor } from './secop.js';
import {
  actualizarProcesos, buscarGuardados, crearProcesos, getAjustes, guardarAvance, guardarFuera, iniciarEjecucion,
  moverPorSistema, procesosActivos, registrarPlazosCortos, setUltimaConsulta, terminarEjecucion,
} from './store.js';
import {
  agruparFases, clasificar, detectarCambios, diasOtorgados, enriquecer, motivoFuera,
} from './vigilancia.js';

const DIA_MS = 86_400_000;
const contar = (lista, claves) => lista.reduce((acc, x) => {
  for (const k of [].concat(claves(x))) acc[k] = (acc[k] || 0) + 1;
  return acc;
}, {});

/** Lo mínimo para revisar después qué se quedó por fuera y por qué. */
const compacto = (p, c, motivo) => ({
  id: p.id,
  nombre: String(p.nombre).slice(0, 160),
  entidad: String(p.entidad).slice(0, 90),
  departamento: p.departamento,
  modalidad: p.modalidad,
  valor: p.precioBase,
  cierre: p.cierre,
  url: p.url,
  referencia: p.referencia,
  lineas: [...c.lineas, ...c.excluidas].map((l) => l.id),
  motivo,
});

// Si un mismo proceso quedó guardado varias veces (una por fase), manda el que ya trabajó el equipo.
const PRIORIDAD = ['ofertado', 'ganado', 'perdido', 'interesante', 'revisar', 'descartado', 'nuevo', 'vencido'];
const porPrioridad = (a, b) => PRIORIDAD.indexOf(a.estadoInterno) - PRIORIDAD.indexOf(b.estadoInterno)
  || String(a.primeraVez || '').localeCompare(String(b.primeraVez || ''));

async function consultar(cfg, ejecucionId) {
  const ahora = Date.now();
  const hoy = diaColombia(ahora);
  const desde = new Date(Date.parse(`${hoy}T00:00:00-05:00`) - cfg.consulta.diasAtras * DIA_MS);
  const enVentana = (p) => p.publicado && fechaUtc(p.publicado) >= desde;

  // 1. Todo lo reciente o sin cerrar: se queda solo lo que toca alguna línea.
  const candidatos = new Set();
  const sinPortafolio = [];
  const fuera = new Map();
  const consultados = await recorrerVentana({ desde, ahora }, (filas) => {
    for (const p of filas) {
      const c = clasificar(p, cfg.lineas);
      if (!c.lineas.length && !c.excluidas.length) continue;
      const clave = p.portafolio || p.id;
      const vigente = p.cierre && fechaColombia(p.cierre).getTime() > ahora;
      const otorgados = diasOtorgados(p);
      if (c.lineas.length && (vigente || (otorgados !== null && otorgados <= cfg.plazoCortoDias))) {
        candidatos.add(clave);
        if (!p.portafolio) sinPortafolio.push(p);
      }
      if (enVentana(p)) fuera.set(clave, { p, c });
    }
  });
  if (!consultados) throw new Error('datos.gov.co no devolvió ningún proceso');

  // 2. Las fases completas de cada candidato y los datos al día de lo que ya está en el tablero.
  const activos = await procesosActivos();
  const portafolioDe = new Map(activos.filter((p) => p.portafolio).map((p) => [p.id, p.portafolio]));
  const antiguos = activos.filter((p) => !p.portafolio).map((p) => p.id);
  for (const f of await traerPor('id', antiguos)) if (f.portafolio) portafolioDe.set(f.id, f.portafolio);
  const procesos = agruparFases([
    ...await traerPor('portafolio', [...candidatos, ...portafolioDe.values()]),
    ...sinPortafolio,
  ]);

  const guardados = new Map(activos.map((p) => [p.id, p]));
  for (const p of await buscarGuardados({
    portafolios: [...candidatos],
    ids: [...candidatos].map((c) => procesos.get(c)?.id).filter(Boolean),
  })) guardados.set(p.id, p);
  const porClave = new Map();
  for (const g of guardados.values()) {
    const clave = g.portafolio || portafolioDe.get(g.id) || [...procesos].find(([, p]) => p.id === g.id)?.[0] || g.id;
    porClave.set(clave, [...(porClave.get(clave) || []), g]);
  }

  // 3. Qué es nuevo, qué cambió y qué sale del tablero.
  const crear = [];
  const actualizar = [];
  const mover = [];
  const cortos = [];
  for (const [clave, p] of procesos) {
    const c = clasificar(p, cfg.lineas);
    const motivo = motivoFuera(p, c, cfg, ahora);
    const otorgados = diasOtorgados(p);
    if (c.lineas.length && otorgados !== null && otorgados <= cfg.plazoCortoDias && (p.precioBase || 0) >= cfg.valorMinimo) {
      const yaCerrado = fechaColombia(p.cierre).getTime() <= ahora;
      cortos.push({
        id: clave, idSecop: p.id, nombre: p.nombre, entidad: p.entidad, nitEntidad: p.nitEntidad, departamento: p.departamento, ciudad: p.ciudad,
        lineas: c.lineas.map((l) => l.id), diasOtorgados: otorgados, valor: p.precioBase, modalidad: p.modalidad, referencia: p.referencia,
        publicado: p.publicadoInicial, cierre: p.cierre, url: p.url, yaCerrado, avisoPendiente: yaCerrado,
      });
    }

    const [principal, ...repetidos] = (porClave.get(clave) || []).sort(porPrioridad);
    for (const r of repetidos) if (r.estadoInterno === 'nuevo') mover.push({ id: r.id, de: 'nuevo', a: 'vencido', motivo: 'Repetido: otra fase del mismo proceso' });

    if (!principal) {
      if (!motivo) crear.push({ ...p, lineas: c.lineas, motivoFuera: null });
      else if (enVentana(p)) fuera.set(clave, { p, c, motivo });
      continue;
    }
    fuera.delete(clave);
    const lineas = c.lineas.length ? c.lineas : principal.lineas || [];
    const cambios = detectarCambios(principal, p).map((x) => ({ ...x, fecha: new Date(ahora).toISOString() }));
    actualizar.push({ guardado: principal, datos: { ...p, lineas, motivoFuera: motivo }, cambios });
    if (motivo && principal.estadoInterno === 'nuevo') mover.push({ id: principal.id, de: 'nuevo', a: 'vencido', motivo });
    if (!motivo && principal.estadoInterno === 'vencido') mover.push({ id: principal.id, de: 'vencido', a: 'nuevo', motivo: 'Vuelve a cumplir los filtros' });
  }
  // Los que SECOP ya no trae: solo se archivan si cerraron o nunca tuvieron una línea nuestra.
  for (const g of activos) {
    if (g.estadoInterno !== 'nuevo' || procesos.has(g.portafolio || portafolioDe.get(g.id))) continue;
    const cerrado = g.cierre && fechaColombia(g.cierre).getTime() <= ahora;
    if (cerrado || !g.lineas?.length) mover.push({ id: g.id, de: 'nuevo', a: 'vencido', motivo: cerrado ? 'Ya cerró' : 'SECOP ya no lo publica' });
  }

  await crearProcesos(crear, { dia: hoy, ejecucionId });
  const actualizados = await actualizarProcesos(actualizar);
  const movidos = await moverPorSistema(mover);
  const plazosCortos = await registrarPlazosCortos(cortos);

  const porDia = new Map();
  for (const [clave, { p, c, motivo }] of fuera) {
    if (procesos.has(clave) && !motivo) continue; // está en el tablero o se acaba de crear
    const dia = diaColombia(fechaUtc(p.publicado));
    porDia.set(dia, [...(porDia.get(dia) || []), compacto(p, c, motivo || motivoFuera(p, c, cfg, ahora) || 'Otra fase del proceso')]);
  }
  await guardarFuera(porDia);

  // 4. Lo que el equipo trabaja y ya cerró: ¿se adjudicó?
  const cerrados = activos.filter((p) => ESTADOS_EN_CURSO.includes(p.estadoInterno) && p.avance?.estado !== 'adjudicado'
    && (!p.cierre || fechaColombia(p.cierre).getTime() <= ahora));
  const { avance, errores } = await verificarAvance(cerrados.map((p) => ({ id: p.id, portafolio: portafolioDe.get(p.id) || p.portafolio })));
  await guardarAvance(avance);

  return {
    hoy,
    nuevosProcesos: crear.map((p) => enriquecer(p, cfg, ahora)).sort((a, b) => b.puntaje - a.puntaje),
    resumen: {
      consultados,
      encontrados: [...procesos.values()].filter((p) => !motivoFuera(p, clasificar(p, cfg.lineas), cfg, ahora)).length,
      nuevos: crear.length,
      actualizados,
      conCambios: actualizar.filter((x) => x.cambios.length).length,
      archivados: movidos,
      plazosCortos,
      fueraDeFiltros: [...porDia.values()].reduce((s, l) => s + l.length, 0),
      // Para métricas, sin tener que leer todos los procesos
      nuevosPorLinea: contar(crear, (p) => p.lineas.map((x) => cfg.lineas.find((l) => l.id === x.id)?.nombre || x.id)),
      nuevosPorModalidad: contar(crear, (p) => p.modalidad || 'Sin modalidad'),
      valorNuevos: crear.reduce((s, p) => s + (p.precioBase || 0), 0),
      error: errores.length ? `No se pudo verificar la adjudicación de lo que está en curso: ${errores.join(' | ')}` : null,
    },
  };
}

let enCurso = null;
/** Corre la consulta completa. Si ya hay una en curso, devuelve esa misma. */
export function ejecutarConsulta({ origen = 'manual', usuario = null } = {}) {
  enCurso ??= (async () => {
    const { vigilancia } = await getAjustes();
    const id = await iniciarEjecucion(origen, usuario);
    try {
      const dataset = await estadoDataset();
      const { hoy, resumen, nuevosProcesos } = await consultar(vigilancia, id);
      const datos = { ...resumen, datasetActualizado: dataset.actualizado, ultimaPublicacion: dataset.ultimaPublicacion };
      await terminarEjecucion(id, datos);
      await setUltimaConsulta({ dia: hoy, ejecucionId: id, nuevos: resumen.nuevos, ...dataset });
      return { id, ...datos, nuevosProcesos };
    } catch (e) {
      await terminarEjecucion(id, { error: e.message, fallida: true }).catch(() => {});
      throw e;
    }
  })().finally(() => { enCurso = null; });
  return enCurso;
}
