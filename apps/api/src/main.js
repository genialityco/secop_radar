import './env.js';
import cors from 'cors';
import express from 'express';
import { DEPARTAMENTOS, ESTADOS_INTERNOS, MODALIDADES } from '@secop/shared';
import { proyecto } from './firebase.js';
import { requiereSesion } from './auth.js';
import {
  getAjustes, setAjustes, restaurarAjustes, listarProcesos, seguirProceso, actualizarSeguimiento,
  conteoPorEstado, listarEjecuciones,
} from './store.js';
import { buscarProcesos, panorama, ultimaPublicacion } from './secop.js';
import { ejecutarAlerta, iniciarProgramacion } from './alertas.js';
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
  whatsapp: { meta: metaConfigurado(), web: estadoWeb() },
  token: Boolean(process.env.SOCRATA_APP_TOKEN),
  alertaProgramada: process.env.ALERTA_PROGRAMADA === 'true',
  estados: ESTADOS_INTERNOS,
  modalidades: MODALIDADES,
  departamentos: DEPARTAMENTOS,
  conteo: await conteoPorEstado(),
  ultimaEjecucion: (await listarEjecuciones(1))[0] || null,
})));

api.get('/dataset', envolver(async () => ({ ultimaPublicacion: await ultimaPublicacion() })));

api.get('/ajustes', envolver(async () => getAjustes()));
api.put('/ajustes', envolver(async (req) => setAjustes(req.body || {}, req.usuario)));
api.post('/ajustes/restaurar', envolver(async () => restaurarAjustes()));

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
    perfilesIds: o.perfilesIds,
    texto: o.texto,
    incluirExcluidos: Boolean(o.incluirExcluidos),
  });
}));

api.post('/panorama', envolver(async (req) => {
  const o = req.body || {};
  const palabras = (o.palabras || []).map((p) => p.trim()).filter(Boolean);
  if (!palabras.length) throw error400('Escriba al menos una palabra');
  return panorama({ palabras, desde: o.desde, hasta: o.hasta, soloAbiertos: Boolean(o.soloAbiertos) });
}));

api.get('/procesos', envolver(async (req) => {
  const estado = req.query.estado || 'seguimiento';
  if (estado !== 'seguimiento' && !ESTADOS_INTERNOS.includes(estado)) throw error400('Estado no válido');
  return listarProcesos({ estado });
}));

api.post('/procesos', envolver(async (req) => {
  const p = req.body;
  if (!p?.id || typeof p.id !== 'string' || p.id.includes('/')) throw error400('Falta el id del proceso');
  return seguirProceso(p, req.usuario);
}));

// Cambio de estado de varios a la vez (p. ej. "Descartar los mostrados" en la Bandeja)
api.post('/procesos/lote', envolver(async (req) => {
  const { ids, estadoInterno } = req.body || {};
  if (!Array.isArray(ids) || !ids.length) throw error400('Faltan los procesos');
  if (ids.length > 2000) throw error400('Máximo 2000 procesos a la vez');
  if (!ESTADOS_INTERNOS.includes(estadoInterno)) throw error400('Estado no válido');
  const validos = ids.filter((id) => typeof id === 'string' && id && !id.includes('/'));
  const actualizados = [];
  let errores = 0;
  for (let i = 0; i < validos.length; i += 20) {
    const lote = validos.slice(i, i + 20);
    const r = await Promise.allSettled(lote.map((id) => actualizarSeguimiento(id, { estadoInterno }, req.usuario)));
    r.forEach((x, k) => (x.status === 'fulfilled' ? actualizados.push(lote[k]) : errores++));
  }
  return { actualizados, errores };
}));

api.patch('/procesos/:id', envolver(async (req) => actualizarSeguimiento(req.params.id, req.body || {}, req.usuario)));

api.post('/alertas/ejecutar', envolver(async (req) => {
  const r = await ejecutarAlerta({ origen: 'manual', enviar: req.body?.enviar !== false, usuario: req.usuario });
  return { ...r, nuevosProcesos: undefined };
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
