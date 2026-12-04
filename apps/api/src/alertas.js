// Ejecución de la alerta: busca en SECOP, guarda lo nuevo en Firestore y avisa por WhatsApp.
import cron from 'node-cron';
import { diaColombia, fechaColombia } from '@secop/shared';
import { db, col } from './firebase.js';
import {
  archivarVencidos, borrarEjecucion, getAjustes, guardarAvance, guardarEncontrados, iniciarEjecucion, terminarEjecucion, listarProcesos, registrarEnvios,
} from './store.js';
import { buscarProcesos } from './secop.js';
import { verificarAvance } from './avance.js';
import { enviarAlerta, motivoNoListo } from './notificar.js';

const contar = (lista, clave) => lista.reduce((acc, x) => {
  for (const k of [].concat(clave(x))) acc[k] = (acc[k] || 0) + 1;
  return acc;
}, {});

let enCurso = null;

const ACTIVOS = ['nuevo', 'interesante', 'cotizando', 'ofertado'];
const VENTANA_REVISION_MS = 60 * 86_400_000;
// Sin fecha de cierre (la mayoría en los datos abiertos) se archiva al pasar este tiempo.
const DIAS_SIN_CIERRE = 30;
const MOTIVO_AVANCE = {
  adjudicado: 'ya adjudicado',
  evaluacion: 'en evaluación (ofertas cerradas)',
  cancelado: 'cancelado en SECOP',
  suspendido: 'suspendido en SECOP',
};

/** Por qué un proceso de la Bandeja ya no está disponible, o null si sigue vigente. */
export function motivoVencido(p, avance, ahora) {
  if (avance) return MOTIVO_AVANCE[avance.estado] || 'ya no está disponible';
  const cierre = fechaColombia(p.cierre)?.getTime();
  if (cierre) return cierre < ahora ? 'ya cerró la recepción de ofertas' : null;
  const publicado = p.publicado ? new Date(`${p.publicado}Z`).getTime() : null;
  if (publicado && publicado < ahora - DIAS_SIN_CIERRE * 86_400_000) return `publicado hace más de ${DIAS_SIN_CIERRE} días, sin fecha de cierre`;
  return null;
}

/**
 * Lo que ya está en la Bandeja o en seguimiento puede haberse adjudicado después de
 * guardarlo: se vuelve a verificar y se marca, para ocultarlo y no recordar su cierre.
 */
export async function revisarGuardados() {
  const [nuevos, seguimiento] = await Promise.all([
    listarProcesos({ estado: 'nuevo' }),
    listarProcesos({ estado: 'seguimiento' }),
  ]);
  const limite = Date.now() - VENTANA_REVISION_MS;
  const pendientes = [...nuevos, ...seguimiento].filter((p) => ACTIVOS.includes(p.estadoInterno)
    && (!p.avance || p.avance.estado === 'evaluacion') // de evaluación puede pasar a adjudicado
    && (p.estadoInterno !== 'nuevo' || !p.publicado || new Date(`${p.publicado}Z`).getTime() > limite));
  const { avance, errores } = await verificarAvance(pendientes.map((p) => ({ id: p.id, portafolio: p.portafolio })));
  const cambiados = new Map([...avance].filter(([id, a]) => {
    const antes = pendientes.find((p) => p.id === id)?.avance;
    return !antes || antes.estado !== a.estado;
  }));
  await guardarAvance(cambiados);

  // Lo que sigue en la Bandeja y ya no está disponible pasa a "vencido" (no se borra:
  // cuenta en las métricas y evita que vuelva a avisarse como nuevo).
  const ahora = Date.now();
  const vencidos = nuevos
    .map((p) => ({ id: p.id, motivo: motivoVencido(p, avance.get(p.id) || p.avance, ahora) }))
    .filter((x) => x.motivo);
  const archivados = await archivarVencidos(vencidos);
  return { revisados: pendientes.length, marcados: cambiados.size, archivados, errores };
}

/**
 * horaria: revisión de cada hora. Solo busca, guarda y avisa lo nuevo con puntaje
 * >= cadaHoraPuntaje (lo avisado ya no se repite en la diaria); no revisa lo guardado ni
 * recuerda cierres, y si no encuentra nada no deja rastro en el historial.
 * Si ya hay una ejecución en curso, la horaria no corre (devuelve null).
 */
export async function ejecutarAlerta({ origen = 'manual', enviar = true, usuario = null, horaria = false } = {}) {
  if (enCurso) return horaria ? null : enCurso; // evita dos ejecuciones simultáneas en esta instancia
  enCurso = (async () => {
    const ajustes = await getAjustes();
    const { alerta } = ajustes;
    const umbral = horaria ? alerta.cadaHoraPuntaje : alerta.puntajeMinimo;
    const idEjec = await iniciarEjecucion(origen, usuario);
    try {
      // Primero lo guardado (así los recordatorios de cierre ya saben si se adjudicó)
      const guardados = horaria
        ? { revisados: 0, marcados: 0, archivados: 0, errores: [] }
        : await revisarGuardados().catch((e) => ({ revisados: 0, marcados: 0, archivados: 0, errores: [e.message] }));

      const { resultados, truncado, descartadosPorAvance, avisoAvance } = await buscarProcesos(ajustes, {
        dias: alerta.diasAtras,
        soloAbiertos: true,
        valorMin: alerta.valorMinimo || undefined,
        puntajeMinimo: umbral,
      });
      const relevantes = resultados.filter((p) => p.puntaje >= umbral);
      const idsNuevos = await guardarEncontrados(relevantes, { ejecucionId: idEjec });
      const nuevos = relevantes.filter((p) => idsNuevos.has(p.id));

      // Recordatorio de cierres para lo que el equipo marcó como interesante / cotizando.
      const ahora = Date.now();
      const porCerrar = alerta.avisarCierres && !horaria
        ? (await listarProcesos({ estado: 'seguimiento' })).filter((p) => {
          if (!['interesante', 'cotizando'].includes(p.estadoInterno) || !p.cierre || p.avance) return false;
          const faltan = fechaColombia(p.cierre).getTime() - ahora;
          return faltan > 0 && faltan < 48 * 3_600_000;
        })
        : [];

      let mensajes = 0;
      let numeros = 0;
      const errores = [];
      const avisos = [];
      if (avisoAvance || guardados.errores.length) avisos.push(avisoAvance || 'No se pudo verificar la adjudicación de lo guardado');
      if (enviar && (nuevos.length || porCerrar.length)) {
        const motivo = motivoNoListo(alerta);
        if (motivo) {
          avisos.push(`WhatsApp: ${motivo}`);
        } else {
          try {
            const r = await enviarAlerta(alerta, { nuevos, porCerrar }, { urgente: horaria });
            mensajes = r.enviados;
            numeros = r.destinos;
            errores.push(...r.errores);
            await registrarEnvios(r.registros.map((x) => ({ ...x, ejecucionId: idEjec })));
          } catch (e) { errores.push(e.message); }
        }
      }

      const resumen = {
        umbral,
        encontrados: relevantes.length,
        nuevos: nuevos.length,
        porCerrar: porCerrar.length,
        // Ya adjudicados / en evaluación: los que no se avisaron y los guardados que se marcaron
        descartadosPorAvance: descartadosPorAvance || 0,
        guardadosMarcados: guardados.marcados,
        archivados: guardados.archivados,
        mensajes,
        numeros,
        canal: alerta.canal,
        enviado: mensajes ? `WhatsApp ${alerta.canal === 'web' ? 'Web' : 'API oficial'}: ${mensajes} mensaje${mensajes === 1 ? '' : 's'} a ${numeros} destino${numeros === 1 ? '' : 's'}` : '',
        truncado,
        // Para métricas, sin tener que leer todos los procesos
        nuevosPorPerfil: contar(nuevos, (p) => p.perfiles.map((x) => x.nombre)),
        nuevosPorModalidad: contar(nuevos, (p) => p.modalidad || 'Sin modalidad'),
        valorNuevos: nuevos.reduce((s, p) => s + (p.precioBase || 0), 0),
        error: [...errores, ...avisos].join(' | ') || null,
      };
      if (horaria && !nuevos.length && !resumen.error) await borrarEjecucion(idEjec);
      else await terminarEjecucion(idEjec, resumen);
      return { id: idEjec, ...resumen, nuevosProcesos: nuevos };
    } catch (e) {
      await terminarEjecucion(idEjec, { error: e.message }).catch(() => {});
      throw e;
    }
  })();
  try {
    return await enCurso;
  } finally {
    enCurso = null;
  }
}

// ---------- Programación: alerta diaria y revisión de cada hora ----------
// Solo con ALERTA_PROGRAMADA=true (producción). Las horas y los días se leen de
// secop_config/ajustes y se vuelven a programar cuando cambian, desde cualquier instancia.
const zona = () => process.env.TZ_ALERTA || 'America/Bogota';
const tareas = { diaria: { tarea: null, expresion: null }, horaria: { tarea: null, expresion: null } };

/**
 * Durante un despliegue pueden convivir dos instancias unos minutos: la primera que
 * reclama el turno en Firestore es la que ejecuta.
 */
async function reclamarTurno(documento, turno) {
  const ref = col.config.doc(documento);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.get('turno') === turno) return false;
    tx.set(ref, { turno, reclamado: new Date() });
    return true;
  });
}

const horaColombia = () => new Date().toLocaleTimeString('en-GB', { timeZone: zona(), hour: '2-digit', hour12: false });
const hora = (v, porDefecto) => (Number.isInteger(Number(v)) && v !== '' && v >= 0 && v <= 23 ? Number(v) : porDefecto);

/** Expresiones cron de cada tarea según la configuración (null = apagada). */
export function expresiones(alerta) {
  const dias = alerta.dias?.length ? alerta.dias.join(',') : '*';
  const [h, m] = String(alerta.hora || '07:00').split(':').map(Number);
  const desde = hora(alerta.cadaHoraDesde, 7);
  const hasta = hora(alerta.cadaHoraHasta, 19);
  // Si "hasta" es menor que "desde" el rango pasa por la medianoche (20 a 8 → 20-23,0-8).
  const horas = desde === hasta ? `${desde}` : desde < hasta ? `${desde}-${hasta}` : `${desde}-23,0-${hasta}`;
  return {
    diaria: alerta.activa ? `${m || 0} ${h || 0} * * ${dias}` : null,
    // A los :30 para no coincidir con la diaria, que suele estar en punto.
    horaria: alerta.cadaHoraActiva ? `30 ${horas} * * ${dias}` : null,
  };
}

function programarTarea(nombre, expresion, fn) {
  const t = tareas[nombre];
  if (expresion === t.expresion) return;
  t.tarea?.stop();
  t.tarea = null;
  t.expresion = expresion;
  if (!expresion) {
    console.log(`[alerta ${nombre}] desactivada en la configuración`);
    return;
  }
  t.tarea = cron.schedule(expresion, async () => {
    try {
      await fn();
    } catch (e) {
      console.error(`[alerta ${nombre}]`, e.message);
    }
  }, { timezone: zona() });
  console.log(`[alerta ${nombre}] programada: "${expresion}" (${zona()})`);
}

function programar(alerta) {
  const expr = expresiones(alerta);
  programarTarea('diaria', expr.diaria, async () => {
    if (!(await reclamarTurno('turno_alerta', `${diaColombia(new Date())} ${alerta.hora}`))) return console.log('[alerta diaria] otra instancia ya la ejecutó');
    const r = await ejecutarAlerta({ origen: 'programada' });
    console.log(`[alerta diaria] ${r.nuevos} nuevos de ${r.encontrados} relevantes · ${r.enviado || 'sin envío'}${r.error ? ` · ${r.error}` : ''}`);
  });
  programarTarea('horaria', expr.horaria, async () => {
    if (!(await reclamarTurno('turno_horaria', `${diaColombia(new Date())} ${horaColombia()}`))) return console.log('[alerta horaria] otra instancia ya la ejecutó');
    const r = await ejecutarAlerta({ origen: 'cada hora', horaria: true });
    if (!r) return console.log('[alerta horaria] había otra ejecución en curso; se omite');
    console.log(`[alerta horaria] ${r.nuevos} nuevos con puntaje ≥ ${r.umbral} · ${r.enviado || 'sin envío'}${r.error ? ` · ${r.error}` : ''}`);
  });
}

export function iniciarProgramacion() {
  if (process.env.ALERTA_PROGRAMADA !== 'true') {
    console.log('[alerta] programación apagada en este servidor (ALERTA_PROGRAMADA != true)');
    return;
  }
  // Escucha la configuración: si alguien cambia la hora desde la app, se reprograma sola.
  col.config.doc('ajustes').onSnapshot(
    async () => programar((await getAjustes()).alerta),
    (e) => console.error('[alerta] no se pudo escuchar la configuración:', e.message),
  );
}
