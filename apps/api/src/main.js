import './env.js';
import cors from 'cors';
import express from 'express';
import { DEPARTAMENTOS, diaColombia, ESTADOS_INTERNOS, MODALIDADES } from '@secop/shared';
import { proyecto } from './firebase.js';
import { requiereSesion } from './auth.js';
import {
  actualizarSeguimiento, getAjustes, getUltimaConsulta, leerFuera, listarEjecuciones, listarProcesos, obtenerProceso,
  procesosActivos, restaurarAjustes, seguirProceso, setAjustes,
} from './store.js';
import { buscarProcesos, panorama, traerPor, ultimaPublicacion } from './secop.js';
import { agruparFases, clasificar, enriquecer, motivoFuera } from './vigilancia.js';
import { ejecutarConsulta } from './consulta.js';
import { enviarAvisoDePrueba, textoAtraso, vistaPrevia } from './aviso.js';
import { correoConfigurado } from './correo.js';
import { iniciarProgramacion } from './alertas.js';
import { enviarPrueba } from './notificar.js';
import { metaConfigurado } from './whatsapp/meta.js';
import {
  cerrarWeb, conectarWeb, desconectarWeb, estadoWeb, iniciarWeb, listarGrupos,
} from './whatsapp/web.js';
import { metricas } from './metricas.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

// El navegador manda el origen sin "/" final: se quita por si se configuró con él.
const origenes = (process.env.WEB_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
console.log('[cors] orígenes permitidos:', origenes.join(', '));
app.use(cors({ origin: origenes }));

app.get('/health', (_req, res) => res.json({ ok: true, at: new Date().toISOString() }));

// Todo lo demás exige sesión de Firebase.
const api = express.Router();
api.use(requiereSesion);
app.use('/api', api);

const envolver = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    if (!e.status || e.status >= 500) console.error(`[${req.method} ${req.originalUrl}]`, e);
    res.status(e.status || 500).json({ error: e.message });
  }
};
const error400 = (msg) => Object.assign(new Error(msg), { status: 400 });

api.get('/estado', envolver(async (req) => ({
  usuario: req.usuario,
  correo: correoConfigurado(),
  whatsapp: { meta: metaConfigurado(), web: estadoWeb() },
  token: Boolean(process.env.SOCRATA_APP_TOKEN),
  alertaProgramada: process.env.ALERTA_PROGRAMADA === 'true',
  estados: ESTADOS_INTERNOS,
  modalidades: MODALIDADES,
  departamentos: DEPARTAMENTOS,
})));

// ---------- tablero ----------
const conPuntaje = async (procesos) => {
  const { vigilancia } = await getAjustes();
  return procesos.map((p) => enriquecer(p, vigilancia));
};
const idValido = (id) => typeof id === 'string' && id && !id.includes('/');

api.get('/tablero', envolver(async () => {
  const [procesos, ultima] = await Promise.all([procesosActivos().then(conPuntaje), getUltimaConsulta()]);
  return { procesos, ultimaConsulta: ultima && { ...ultima, atraso: textoAtraso(ultima) }, hoy: diaColombia(Date.now()) };
}));

api.get('/dataset', envolver(async () => ({ ultimaPublicacion: await ultimaPublicacion() })));

api.get('/ajustes', envolver(async () => getAjustes()));
api.put('/ajustes', envolver(async (req) => setAjustes(req.body || {}, req.usuario)));
api.post('/ajustes/restaurar', envolver(async (req) => restaurarAjustes(req.usuario)));

api.post('/buscar', envolver(async (req) => {
  const o = req.body || {};
  return buscarProcesos(await getAjustes(), {
    dias: Number(o.dias) || 7,
    desde: o.desde || undefined,
    hasta: o.hasta || undefined,
    soloAbiertos: o.soloAbiertos !== false,
    modalidades: o.modalidades?.length ? o.modalidades : undefined,
    departamentos: o.departamentos?.length ? o.departamentos : undefined,
    valorMin: o.valorMin || undefined,
    valorMax: o.valorMax || undefined,
    lineasIds: o.lineasIds,
    texto: o.texto,
    incluirFuera: Boolean(o.incluirFuera),
  });
}));

api.post('/panorama', envolver(async (req) => {
  const o = req.body || {};
  const palabras = (o.palabras || []).map((p) => p.trim()).filter(Boolean);
  if (!palabras.length) throw error400('Escriba al menos una palabra');
  return panorama({ palabras, desde: o.desde, hasta: o.hasta, soloAbiertos: Boolean(o.soloAbiertos) });
}));

// Un estado completo (descartados, vencidos…): el tablero solo carga los activos.
api.get('/procesos', envolver(async (req) => {
  const { estado } = req.query;
  if (!ESTADOS_INTERNOS.includes(estado)) throw error400('Estado no válido');
  return conPuntaje(await listarProcesos({ estado }));
}));

api.get('/procesos/:id', envolver(async (req) => {
  const p = await obtenerProceso(req.params.id);
  if (!p) throw Object.assign(new Error('Ese proceso no está en el tablero'), { status: 404 });
  return (await conPuntaje([p]))[0];
}));

// Trae al tablero un proceso visto en Buscar o en "Fuera de filtros". Los datos se piden a SECOP, no al navegador.
api.post('/procesos', envolver(async (req) => {
  const { id } = req.body || {};
  if (!idValido(id)) throw error400('Falta el id del proceso');
  const [fila] = await traerPor('id', [id]);
  if (!fila) throw Object.assign(new Error('SECOP ya no publica ese proceso'), { status: 404 });
  const filas = fila.portafolio ? await traerPor('portafolio', [fila.portafolio]) : [fila];
  const [p] = agruparFases(filas).values();
  const { vigilancia } = await getAjustes();
  const c = clasificar(p, vigilancia.lineas);
  const guardado = await seguirProceso({ ...p, lineas: c.lineas, motivoFuera: motivoFuera(p, c, vigilancia) }, req.usuario);
  return enriquecer(guardado, vigilancia);
}));

// Lo de nuestras líneas que no pasó los filtros, por día de publicación
api.get('/fuera', envolver(async (req) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.query.dia || '')) throw error400('Falta el día (AAAA-MM-DD)');
  return leerFuera(req.query.dia);
}));

// Cambio de estado de varios a la vez (p. ej. "Descartar los mostrados" en la Bandeja)
api.post('/procesos/lote', envolver(async (req) => {
  const { ids, estadoInterno, motivoDescarte } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) throw error400('Faltan los procesos');
  if (ids.length > 2000) throw error400('Máximo 2000 procesos a la vez');
  if (!ESTADOS_INTERNOS.includes(estadoInterno)) throw error400('Estado no válido');
  const validos = ids.filter(idValido);
  const actualizados = [];
  let errores = 0;
  for (let i = 0; i < validos.length; i += 20) {
    const lote = validos.slice(i, i + 20);
    const r = await Promise.allSettled(lote.map((id) => actualizarSeguimiento(id, { estadoInterno, motivoDescarte }, req.usuario)));
    r.forEach((x, k) => (x.status === 'fulfilled' ? actualizados.push(lote[k]) : errores++));
  }
  return { actualizados, errores };
}));

api.patch('/procesos/:id', envolver(async (req) => (
  (await conPuntaje([await actualizarSeguimiento(req.params.id, req.body || {}, req.usuario)]))[0]
)));

// ---------- consulta y aviso ----------
// Tarda cerca de un minuto: se deja corriendo y el tablero pregunta cómo va.
const manual = { enCurso: false, resultado: null, error: null };
api.post('/consulta', envolver(async (req) => {
  if (!manual.enCurso) {
    Object.assign(manual, { enCurso: true, resultado: null, error: null });
    ejecutarConsulta({ origen: 'manual', usuario: req.usuario })
      .then(({ nuevosProcesos, ...r }) => { manual.resultado = r; })
      .catch((e) => { console.error('[consulta manual]', e); manual.error = e.message; })
      .finally(() => { manual.enCurso = false; });
  }
  return manual;
}));
api.get('/consulta', envolver(async () => manual));

api.get('/aviso/vista', envolver(async () => vistaPrevia()));
api.post('/aviso/probar', envolver(async (req) => {
  if (!req.usuario.email) throw error400('Su usuario no tiene correo');
  try {
    await enviarAvisoDePrueba(req.usuario.email);
  } catch (e) { throw error400(e.message); }
  return { enviado: req.usuario.email };
}));

api.get('/alertas/ejecuciones', envolver(async () => listarEjecuciones(30)));

api.post('/alertas/probar', envolver(async () => {
  const { alerta } = await getAjustes();
  let r;
  try {
    r = await enviarPrueba(alerta);
  } catch (e) {
    throw error400(e.message);
  }
  if (r.errores.length) throw new Error(r.errores.join(' | '));
  return { ok: true, enviado: [`${r.enviados} mensaje(s) a ${r.destinos} destino(s)`] };
}));

// WhatsApp Web (Baileys): vinculación del número y grupos
api.get('/whatsapp/web', envolver(async () => estadoWeb()));
api.post('/whatsapp/web/conectar', envolver(async (req) => conectarWeb(req.body?.telefono || null)));
api.post('/whatsapp/web/desconectar', envolver(async () => desconectarWeb()));
api.get('/whatsapp/web/grupos', envolver(async () => listarGrupos()));

api.get('/metricas', envolver(async (req) => metricas({ dias: Math.min(Math.max(Number(req.query.dias) || 30, 7), 365) })));

const puerto = Number(process.env.PORT || 3100);
const servidor = app.listen(puerto, () => {
  console.log(`API Radar SECOP en el puerto ${puerto} · Firebase: ${proyecto}`);
  iniciarProgramacion();
  iniciarWeb().catch((e) => console.error('[whatsapp-web]', e.message));
});

// App Platform envía SIGTERM al reemplazar la instancia: se cierra el socket de WhatsApp
// para que la nueva instancia tome la sesión sin pelearla.
for (const senal of ['SIGTERM', 'SIGINT']) {
  process.once(senal, async () => {
    await cerrarWeb().catch(() => {});
    servidor.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
