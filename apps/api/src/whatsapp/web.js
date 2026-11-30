// WhatsApp Web con Baileys (librería NO oficial). Un número se vincula escaneando un QR
// o con un código de 8 caracteres; la sesión se guarda en Firestore
// (secop_whatsapp_web/radar/auth) y se reconecta sola al arrancar la API.
// A diferencia de la API oficial, permite texto libre y escribir a grupos.
// Adaptado de GEN-Tasks (backend/src/whatsapp/whatsapp-web.service.ts).
//
// Debe correr en UNA sola instancia: si dos abren la misma sesión, WhatsApp cierra una
// (connectionReplaced). Por eso solo se activa con WHATSAPP_WEB_ENABLED=true (producción).
import QRCode from 'qrcode';
import { normalizarTelefono } from '@secop/shared';
import { db, col } from '../firebase.js';
import { usarAuthEnFirestore } from './auth-state.js';

const SESION = 'radar';
const MAX_ESPERA_RECONEXION_MS = 60_000;

export const webHabilitado = () => process.env.WHATSAPP_WEB_ENABLED === 'true';

let baileysMod = null;
const cargarBaileys = () => (baileysMod ??= import('baileys'));

const docSesion = () => col.whatsappWeb.doc(SESION);
const coleccionAuth = () => docSesion().collection('auth');

/** Estado en memoria de la conexión. */
const rt = {
  estado: 'DESCONECTADO', // DESCONECTADO | CONECTANDO | QR | CONECTADO
  sock: null,
  qr: null, // data URL del QR
  codigo: null, // código de vinculación de 8 caracteres
  telefonoVinculacion: null,
  codigoPedido: false,
  telefono: null,
  nombre: null,
  error: null,
  auth: null,
  reintentos: 0,
  cerrando: false,
  temporizador: null,
};

// Baileys registra como "error" muchos eventos benignos: se silencia.
const nada = () => undefined;
const loggerBaileys = { level: 'silent', child: () => loggerBaileys, trace: nada, debug: nada, info: nada, warn: nada, error: nada, fatal: nada };

/** Por QR basta con `me`; por código, Baileys solo marca `registered` al confirmarse en el teléfono. */
const vinculado = (creds) => Boolean(creds.me) && (!creds.pairingCode || creds.registered);
const jidATelefono = (jid) => jid?.split(/[:@]/)[0] || null;

// ---------- estado y vinculación ----------
export function estadoWeb() {
  return {
    habilitado: webHabilitado(),
    estado: rt.estado,
    qr: rt.qr,
    codigo: rt.codigo,
    telefono: rt.telefono,
    nombre: rt.nombre,
    error: rt.error,
  };
}

/** Inicia la conexión. Sin sesión guardada pasa a QR (o a código si se da `telefono`). */
export async function conectarWeb(telefono) {
  exigirHabilitado();
  let telefonoVinculacion = null;
  if (telefono) {
    telefonoVinculacion = normalizarTelefono(telefono);
    if (!telefonoVinculacion) throw Object.assign(new Error('Teléfono inválido'), { status: 400 });
  }
  if (rt.estado === 'DESCONECTADO') {
    await iniciar(telefonoVinculacion);
  } else if (rt.estado === 'QR' && rt.telefonoVinculacion !== telefonoVinculacion) {
    cerrarSocket(); // cambió de QR a código (o de número) mientras esperaba
    await iniciar(telefonoVinculacion);
  }
  return estadoWeb();
}

/** Cierra la sesión en WhatsApp (desvincula el dispositivo) y borra las credenciales. */
export async function desconectarWeb() {
  rt.cerrando = true;
  clearTimeout(rt.temporizador);
  const sock = rt.sock;
  rt.sock = null;
  if (sock) await sock.logout().catch(() => sock.end(undefined));
  Object.assign(rt, { estado: 'DESCONECTADO', qr: null, codigo: null, telefono: null, nombre: null, error: null, auth: null });
  await borrarAuth();
  return estadoWeb();
}

/** Reconecta al arrancar si la sesión quedó vinculada antes del reinicio. */
export async function iniciarWeb() {
  if (!webHabilitado()) {
    console.log('[whatsapp-web] deshabilitado en este servidor (WHATSAPP_WEB_ENABLED != true)');
    return;
  }
  const snap = await docSesion().get();
  if (snap.exists && snap.get('vinculado')) {
    iniciar().catch((e) => console.error('[whatsapp-web] no se pudo reconectar:', e.message));
  }
}

export async function cerrarWeb() {
  rt.cerrando = true;
  clearTimeout(rt.temporizador);
  rt.sock?.end(undefined);
}

// ---------- grupos y envío ----------
/** Grupos de los que el número vinculado es miembro. */
export async function listarGrupos() {
  const sock = exigirSocket();
  const grupos = await sock.groupFetchAllParticipating();
  return Object.values(grupos)
    .map((g) => ({ id: g.id, nombre: g.subject, miembros: g.size ?? g.participants?.length ?? 0 }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/** destino: teléfono (dígitos) o JID de grupo (…@g.us). Devuelve el id del mensaje. */
export async function enviarTextoWeb(destino, texto) {
  const sock = exigirSocket();
  let jid;
  if (String(destino).endsWith('@g.us')) {
    jid = destino;
  } else {
    const n = normalizarTelefono(destino);
    if (!n) throw new Error(`Teléfono inválido: ${destino}`);
    jid = `${n}@s.whatsapp.net`;
  }
  const enviado = await sock.sendMessage(jid, { text: texto });
  return enviado?.key?.id ?? null;
}

// ---------- conexión ----------
async function iniciar(telefonoVinculacion = null) {
  clearTimeout(rt.temporizador);
  Object.assign(rt, {
    cerrando: false, estado: 'CONECTANDO', qr: null, codigo: null, codigoPedido: false, telefonoVinculacion,
  });
  try {
    const baileys = await cargarBaileys();
    rt.auth ??= await usarAuthEnFirestore(baileys, coleccionAuth());
    // Una vinculación por código que no se completó deja `me` sin registrar: se descarta.
    if (rt.auth.state.creds.me && !vinculado(rt.auth.state.creds)) {
      await db.recursiveDelete(coleccionAuth());
      rt.auth = await usarAuthEnFirestore(baileys, coleccionAuth());
    }
    const { state, guardarCreds } = rt.auth;
    // La versión del protocolo cambia seguido; con una antigua WhatsApp rechaza la conexión.
    const version = await baileys.fetchLatestBaileysVersion().then((r) => r.version).catch(() => undefined);

    const sock = baileys.default({
      auth: { creds: state.creds, keys: baileys.makeCacheableSignalKeyStore(state.keys, loggerBaileys) },
      logger: loggerBaileys,
      browser: baileys.Browsers.ubuntu('Radar SECOP'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      // Solo se envía: no procesar estados ni canales ajenos (menos lecturas y escrituras de claves).
      shouldIgnoreJid: (jid) => baileys.isJidStatusBroadcast?.(jid) || baileys.isJidNewsletter?.(jid) || false,
      ...(version ? { version } : {}),
    });
    rt.sock = sock;

    sock.ev.on('creds.update', () => {
      guardarCreds().catch((e) => console.error('[whatsapp-web] no se pudieron guardar las credenciales:', e.message));
    });
    sock.ev.on('connection.update', (u) => {
      alActualizarConexion(baileys, sock, u).catch((e) => console.error('[whatsapp-web]', e.message));
    });
  } catch (e) {
    rt.estado = 'DESCONECTADO';
    rt.error = e.message;
    throw e;
  }
}

async function alActualizarConexion(baileys, sock, u) {
  if (rt.sock !== sock) return; // eventos de un socket ya reemplazado

  if (u.qr) {
    rt.estado = 'QR';
    if (!rt.telefonoVinculacion) {
      rt.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 280 });
    } else if (!rt.codigoPedido) {
      // Vinculación por código: se pide una vez por conexión, en el primer evento qr.
      rt.codigoPedido = true;
      try {
        rt.codigo = await sock.requestPairingCode(rt.telefonoVinculacion);
      } catch (e) {
        rt.error = `No se pudo generar el código de vinculación: ${e.message}`;
        cerrarSocket();
        rt.estado = 'DESCONECTADO';
      }
    }
  }

  if (u.connection === 'open') {
    const usuario = sock.user;
    const jidTelefono = [usuario?.phoneNumber, usuario?.id].find((j) => j?.endsWith('@s.whatsapp.net'));
    Object.assign(rt, {
      estado: 'CONECTADO', qr: null, codigo: null, telefonoVinculacion: null, reintentos: 0, error: null,
      telefono: jidATelefono(jidTelefono), nombre: usuario?.name ?? usuario?.notify ?? null,
    });
    console.log(`[whatsapp-web] conectado (${rt.telefono ?? 'sin número'})`);
    await docSesion().set({ vinculado: true, telefono: rt.telefono, nombre: rt.nombre, actualizado: new Date() }, { merge: true });
    return;
  }

  if (u.connection !== 'close') return;

  rt.sock = null;
  rt.qr = null;
  rt.codigo = null;
  if (rt.cerrando) {
    rt.estado = 'DESCONECTADO';
    return;
  }

  const { DisconnectReason } = baileys;
  const codigo = u.lastDisconnect?.error?.output?.statusCode;
  console.warn(`[whatsapp-web] desconectado (código ${codigo ?? 'desconocido'})`);

  if (codigo === DisconnectReason.loggedOut) {
    Object.assign(rt, { estado: 'DESCONECTADO', telefono: null, nombre: null, auth: null, error: 'La sesión se cerró desde el teléfono. Vuelva a vincular el número.' });
    await borrarAuth();
    return;
  }
  if (codigo === DisconnectReason.connectionReplaced) {
    rt.estado = 'DESCONECTADO';
    rt.error = 'La sesión se abrió en otro lugar (otra instancia de la API). Reconecte si corresponde.';
    return;
  }
  // Sin vincular: el QR o el código expiró. Tras vincular, WhatsApp pide reiniciar (restartRequired).
  const estaVinculado = rt.auth ? vinculado(rt.auth.state.creds) : false;
  if (!estaVinculado && codigo !== DisconnectReason.restartRequired) {
    rt.estado = 'DESCONECTADO';
    rt.error = rt.telefonoVinculacion ? 'El código de vinculación expiró sin usarse.' : 'El código QR expiró sin ser escaneado.';
    return;
  }

  rt.estado = 'CONECTANDO';
  const espera = codigo === DisconnectReason.restartRequired ? 0 : Math.min(MAX_ESPERA_RECONEXION_MS, 2_000 * 2 ** rt.reintentos++);
  rt.temporizador = setTimeout(() => {
    iniciar().catch((e) => console.error('[whatsapp-web] reconexión fallida:', e.message));
  }, espera);
}

function cerrarSocket() {
  const sock = rt.sock;
  rt.sock = null;
  sock?.end(undefined);
}

async function borrarAuth() {
  await db.recursiveDelete(coleccionAuth());
  await docSesion().set({ vinculado: false, telefono: null, nombre: null, actualizado: new Date() }, { merge: true });
}

function exigirSocket() {
  exigirHabilitado();
  if (!rt.sock || rt.estado !== 'CONECTADO') {
    throw Object.assign(new Error('WhatsApp Web no está conectado. Vincule un número en Configuración.'), { status: 400 });
  }
  return rt.sock;
}

function exigirHabilitado() {
  if (!webHabilitado()) {
    throw Object.assign(new Error('WhatsApp Web está deshabilitado en este servidor (WHATSAPP_WEB_ENABLED != true).'), { status: 400 });
  }
}
