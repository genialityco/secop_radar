// Programación: consulta diaria, aviso diario y revisión de cada hora.
// Solo con ALERTA_PROGRAMADA=true (producción). Las horas y los días se leen de
// secop_config/ajustes y se vuelven a programar cuando cambian, desde cualquier instancia.
import cron from 'node-cron';
import { diaColombia } from '@secop/shared';
import { db, col } from './firebase.js';
import { avisarFalla, enviarAviso } from './aviso.js';
import { ejecutarConsulta } from './consulta.js';
import { enviarUrgentes, motivoNoListo } from './notificar.js';
import { estadoDataset } from './secop.js';
import { getAjustes, getUltimaConsulta, registrarEnvios } from './store.js';

const zona = () => process.env.TZ_ALERTA || 'America/Bogota';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const PAUSA_REINTENTO_MS = 5 * 60_000;
const REPONER_HASTA_MIN = 180; // si el servidor estaba caído a la hora del aviso, lo manda al volver

/**
 * Durante un despliegue pueden convivir dos instancias unos minutos: la primera que
 * reclama el turno en Firestore es la que ejecuta.
 */
export async function reclamarTurno(documento, turno) {
  const ref = col.config.doc(documento);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.get('turno') === turno) return false;
    tx.set(ref, { turno, reclamado: new Date() });
    return true;
  });
}

const hoy = () => diaColombia(Date.now());

/** Una sola alerta técnica por día y por tipo de falla. */
async function alertaTecnica(tipo, que, error) {
  if (await reclamarTurno(`turno_falla_${tipo}`, hoy())) await avisarFalla(que, error);
}

/** Consulta con reintentos. Devuelve el mensaje de error si no se logró, o null. */
async function consultarConReintentos(origen, intentos, pausa = PAUSA_REINTENTO_MS) {
  for (let i = 1; ; i++) {
    try {
      const r = await ejecutarConsulta({ origen });
      console.log(`[consulta] ${r.nuevos} nuevos · ${r.encontrados} abiertos de ${r.consultados} revisados`);
      return null;
    } catch (e) {
      console.error(`[consulta] intento ${i} de ${intentos}:`, e.message);
      if (i >= intentos) {
        await alertaTecnica('consulta', 'La consulta diaria a SECOP falló', e.message);
        return e.message;
      }
      await esperar(pausa);
    }
  }
}

async function turnoConsulta() {
  if (await reclamarTurno('turno_consulta', hoy())) await consultarConReintentos('programada', 3);
}

/** El aviso sale siempre: con lo nuevo, diciendo que no hubo nada o diciendo que la consulta falló. */
export async function turnoAviso() {
  if (!(await reclamarTurno('turno_aviso', hoy()))) return;
  const ultima = await getUltimaConsulta();
  const error = ultima?.dia === hoy() ? null : await consultarConReintentos('antes del aviso', 1);
  const r = await enviarAviso({ error });
  console.log(`[aviso] ${r.asunto} · correo ${r.correoOk ? 'enviado' : 'NO enviado'}${r.errores.length ? ` · ${r.errores.join(' | ')}` : ''}`);
  if (!r.correoOk) await alertaTecnica('aviso', 'El aviso diario no salió por correo', r.errores.join(' | '));
}

/** Solo consulta si datos.gov.co cargó datos desde la última vez; avisa por WhatsApp lo de puntaje alto. */
async function turnoHoraria() {
  const hora = new Date().toLocaleTimeString('en-GB', { timeZone: zona(), hour: '2-digit', hour12: false });
  if (!(await reclamarTurno('turno_horaria', `${hoy()} ${hora}`))) return;
  const [{ actualizado }, ultima, { alerta, vigilancia }] = await Promise.all([estadoDataset(), getUltimaConsulta(), getAjustes()]);
  if (!actualizado || actualizado === ultima?.actualizado) return;
  const r = await ejecutarConsulta({ origen: 'datos nuevos' });
  const altos = r.nuevosProcesos.filter((p) => p.puntaje >= vigilancia.cadaHora.puntaje);
  console.log(`[cada hora] ${r.nuevos} nuevos, ${altos.length} con puntaje ≥ ${vigilancia.cadaHora.puntaje}`);
  const motivo = altos.length ? motivoNoListo(alerta) : null;
  if (motivo) console.warn('[cada hora] sin envío:', motivo);
  else if (altos.length) await registrarEnvios((await enviarUrgentes(alerta, altos)).registros);
}

// ---------- cron ----------
const tareas = {};
const cronDe = (hhmm, dias = '*') => { const [h, m] = hhmm.split(':').map(Number); return `${m} ${h} * * ${dias}`; };

/** Expresión cron de cada tarea según la configuración (null = apagada). */
export function expresiones({ consulta, aviso, cadaHora }) {
  const { desde, hasta } = cadaHora;
  // Si "hasta" es menor que "desde" el rango pasa por la medianoche (20 a 8 → 20-23,0-8).
  const horas = desde === hasta ? `${desde}` : desde < hasta ? `${desde}-${hasta}` : `${desde}-23,0-${hasta}`;
  return {
    consulta: cronDe(consulta.hora),
    aviso: aviso.activo ? cronDe(aviso.hora, aviso.dias.join(',')) : null,
    horaria: cadaHora.activa ? `30 ${horas} * * *` : null,
  };
}

function programarTarea(nombre, expresion, fn) {
  const t = tareas[nombre];
  if (t && t.expresion === expresion) return;
  t?.tarea?.stop();
  tareas[nombre] = { expresion, tarea: null };
  if (!expresion) return console.log(`[${nombre}] desactivada en la configuración`);
  tareas[nombre].tarea = cron.schedule(expresion, () => fn().catch((e) => {
    console.error(`[${nombre}]`, e);
    return alertaTecnica(nombre, `Falló la tarea «${nombre}»`, e.message).catch(() => {});
  }), { timezone: zona() });
  console.log(`[${nombre}] programada: "${expresion}" (${zona()})`);
}

/** ¿Ya pasó la hora del aviso de hoy, pero hace poco? (un despliegue o una caída a las 6:30) */
export function avisoPorReponer({ aviso }, ahora = new Date()) {
  const local = new Date(ahora.toLocaleString('en-US', { timeZone: zona() }));
  const [h, m] = aviso.hora.split(':').map(Number);
  const minutos = local.getHours() * 60 + local.getMinutes() - (h * 60 + m);
  return aviso.activo && aviso.dias.includes(local.getDay()) && minutos > 0 && minutos <= REPONER_HASTA_MIN;
}

export function iniciarProgramacion() {
  if (process.env.ALERTA_PROGRAMADA !== 'true') {
    console.log('[programación] apagada en este servidor (ALERTA_PROGRAMADA != true)');
    return;
  }
  let primera = true;
  // Escucha la configuración: si alguien cambia la hora desde la app, se reprograma sola.
  col.config.doc('ajustes').onSnapshot(
    async () => {
      try {
        const { vigilancia } = await getAjustes();
        const expr = expresiones(vigilancia);
        programarTarea('consulta', expr.consulta, turnoConsulta);
        programarTarea('aviso', expr.aviso, turnoAviso);
        programarTarea('horaria', expr.horaria, turnoHoraria);
        if (primera && avisoPorReponer(vigilancia)) await turnoAviso(); // el turno evita que salga dos veces
        primera = false;
      } catch (e) { console.error('[programación]', e); }
    },
    (e) => console.error('[programación] no se pudo escuchar la configuración:', e.message),
  );
}
