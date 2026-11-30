// Ejecución de la alerta: busca en SECOP, guarda lo nuevo en Firestore y avisa por WhatsApp.
import cron from 'node-cron';
import { diaColombia, fechaColombia } from '@secop/shared';
import { db, col } from './firebase.js';
import {
  archivarVencidos, getAjustes, guardarAvance, guardarEncontrados, iniciarEjecucion, terminarEjecucion, listarProcesos, registrarEnvios,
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

export async function ejecutarAlerta({ origen = 'manual', enviar = true, usuario = null } = {}) {
  if (enCurso) return enCurso; // evita dos ejecuciones simultáneas en esta instancia
  enCurso = (async () => {
    const ajustes = await getAjustes();
    const { alerta } = ajustes;
    const idEjec = await iniciarEjecucion(origen, usuario);
    try {
      // Primero lo guardado (así los recordatorios de cierre ya saben si se adjudicó)
      const guardados = await revisarGuardados().catch((e) => ({ revisados: 0, marcados: 0, archivados: 0, errores: [e.message] }));

      const { resultados, truncado, descartadosPorAvance, avisoAvance } = await buscarProcesos(ajustes, {
        dias: alerta.diasAtras,
        soloAbiertos: true,
        valorMin: alerta.valorMinimo || undefined,
        puntajeMinimo: alerta.puntajeMinimo,
      });
      const relevantes = resultados.filter((p) => p.puntaje >= alerta.puntajeMinimo);
      const idsNuevos = await guardarEncontrados(relevantes, { ejecucionId: idEjec });
      const nuevos = relevantes.filter((p) => idsNuevos.has(p.id));

      // Recordatorio de cierres para lo que el equipo marcó como interesante / cotizando.
      const ahora = Date.now();
      const porCerrar = alerta.avisarCierres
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
            const r = await enviarAlerta(alerta, { nuevos, porCerrar });
            mensajes = r.enviados;
            numeros = r.destinos;
            errores.push(...r.errores);
            await registrarEnvios(r.registros.map((x) => ({ ...x, ejecucionId: idEjec })));
          } catch (e) { errores.push(e.message); }
        }
      }

      const resumen = {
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
      await terminarEjecucion(idEjec, resumen);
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

// ---------- Programación diaria ----------
// Solo con ALERTA_PROGRAMADA=true (producción). La hora y los días se leen de
// secop_config/ajustes y se vuelven a programar cuando cambian, desde cualquier instancia.
let tarea = null;
let expresionActual = null;
const zona = () => process.env.TZ_ALERTA || 'America/Bogota';

/**
 * Durante un despliegue pueden convivir dos instancias unos minutos: la primera que
 * reclama el día y la hora en Firestore es la que ejecuta.
 */
async function reclamarTurno(hora) {
  const ref = col.config.doc('turno_alerta');
  const turno = `${diaColombia(new Date())} ${hora}`;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.get('turno') === turno) return false;
    tx.set(ref, { turno, reclamado: new Date() });
    return true;
  });
}

function programar(alerta) {
  const [h, m] = String(alerta.hora || '07:00').split(':').map(Number);
  const dias = alerta.dias?.length ? alerta.dias.join(',') : '*';
  const expresion = alerta.activa ? `${m || 0} ${h || 0} * * ${dias}` : null;
  if (expresion === expresionActual) return;

  tarea?.stop();
  tarea = null;
  expresionActual = expresion;
  if (!expresion) {
    console.log('[alerta] desactivada en la configuración');
    return;
  }
  tarea = cron.schedule(expresion, async () => {
    try {
      if (!(await reclamarTurno(alerta.hora))) return console.log('[alerta] otra instancia ya la ejecutó');
      const r = await ejecutarAlerta({ origen: 'programada' });
      console.log(`[alerta] ${r.nuevos} nuevos de ${r.encontrados} relevantes · ${r.enviado || 'sin envío'}${r.error ? ` · ${r.error}` : ''}`);
    } catch (e) {
      console.error('[alerta]', e.message);
    }
  }, { timezone: zona() });
  console.log(`[alerta] programada: "${expresion}" (${zona()})`);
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
