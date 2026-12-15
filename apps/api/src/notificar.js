// Envío por WhatsApp (segundo canal, después del correo) por uno de dos medios (alerta.canal):
//
//  - 'meta': API oficial de Meta (Cloud API). Plantilla aprobada con un parámetro, p. ej.
//      "Hola, apareció esta nueva información en el Radar SECOP: {{1}}"
//    Un mensaje por oportunidad, solo a números.
//  - 'web': WhatsApp Web con Baileys (no oficial). Texto libre con formato: un resumen
//    por destino, a números y a grupos.
import {
  enlaceDirectoSecop, enlaceSecop, fechaColombia, fechaCorta, normalizarTelefono, pesos,
} from '@secop/shared';
import { enviarPlantilla, metaConfigurado, parametroSeguro } from './whatsapp/meta.js';
import { enviarTextoWeb, estadoWeb, webHabilitado } from './whatsapp/web.js';

const PAUSA_META_MS = 400;
const PAUSA_WEB_MS = 2500; // desde un número normal no conviene enviar en ráfaga
const MAX_CARACTERES_WEB = 3500;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const recortar = (s = '', n) => {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const cierreTexto = (p) => (p.cierre ? fechaCorta(fechaColombia(p.cierre)) : 'ver en SECOP');

/**
 * Enlace al proceso. Si datos.gov.co aún no lo trae (llega como la página de inicio de
 * sesión), la referencia para buscarlo y el buscador público de SECOP.
 */
const enlaceTexto = (p) => (enlaceDirectoSecop(p.url)
  ? p.url
  : `Buscar en SECOP la ref. ${p.referencia || p.id}: ${enlaceSecop(p)}`);

// ---------- canal 'meta': un mensaje de plantilla por oportunidad ----------
export function lineaProceso(p, prefijo = '') {
  return parametroSeguro([
    `${prefijo}${recortar(p.nombre, 220)}`,
    `${recortar(p.entidad, 90)}${p.departamento ? ` (${p.departamento})` : ''}`,
    p.modalidad,
    pesos(p.precioBase),
    `Cierre: ${cierreTexto(p)}`,
    `Puntaje ${p.puntaje}`,
    enlaceTexto(p),
  ].filter(Boolean).join(' · '));
}

/** Revisión de cada hora: un mensaje por oportunidad de puntaje alto. */
export function mensajesMeta(procesos, maximo = 10) {
  const mensajes = procesos.slice(0, maximo).map((p) => ({ procesoId: p.id, tipo: 'urgente', texto: lineaProceso(p, '🔥 Prioridad alta: ') }));
  const restantes = procesos.length - mensajes.length;
  if (restantes > 0) {
    mensajes.push({ procesoId: null, tipo: 'resumen', texto: parametroSeguro(`hay ${restantes} más en el tablero del Radar SECOP. ${process.env.WEB_URL || ''}`) });
  }
  return mensajes;
}

// ---------- canal 'web': resumen con formato, partido en varios mensajes si es largo ----------
const plano = (s = '') => String(s).replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();

function bloqueWeb(p) {
  return [
    `*${p.puntaje} · ${recortar(plano(p.nombre), 160)}*`,
    `${recortar(plano(p.entidad), 90)}${p.departamento ? ` (${plano(p.departamento)})` : ''}`,
    `${plano(p.modalidad)} · ${pesos(p.precioBase)} · Cierre: ${cierreTexto(p)}`,
    enlaceTexto(p),
  ].filter(Boolean).join('\n');
}

/** Revisión de cada hora: un resumen, partido en varios mensajes si es largo. */
export function mensajesWeb(procesos, maximo = 15) {
  const incluidos = procesos.slice(0, maximo);
  const restantes = procesos.length - incluidos.length;
  const partes = [
    `🔥 *Radar SECOP · Prioridad alta*\n${procesos.length} proceso${procesos.length === 1 ? ' nuevo' : 's nuevos'} con puntaje alto`,
    ...incluidos.map(bloqueWeb),
    [
      restantes > 0 ? `… y ${restantes} más en el tablero.` : '',
      process.env.WEB_URL ? `Tablero: ${process.env.WEB_URL}` : '',
      '_Confirme requisitos y hora de cierre en SECOP II._',
    ].filter(Boolean).join('\n'),
  ];

  const textos = [];
  let actual = '';
  for (const parte of partes) {
    const candidato = actual ? `${actual}\n\n${parte}` : parte;
    if (candidato.length > MAX_CARACTERES_WEB && actual) {
      textos.push(actual);
      actual = parte;
    } else {
      actual = candidato;
    }
  }
  if (actual) textos.push(actual);
  return textos.map((texto, i) => ({ procesoId: null, tipo: i === 0 ? 'resumen' : 'resumen-cont', texto }));
}

// ---------- envío ----------
/** Destinos del canal: números normalizados y, en 'web', JIDs de grupos. */
function destinos(alerta) {
  const numeros = [...new Set((alerta.telefonos || []).map(normalizarTelefono).filter(Boolean))]
    .map((n) => ({ id: n, nombre: n, tipo: 'numero' }));
  const grupos = alerta.canal === 'web'
    ? (alerta.grupos || []).filter((g) => g?.id?.endsWith('@g.us')).map((g) => ({ id: g.id, nombre: g.nombre || g.id, tipo: 'grupo' }))
    : [];
  return [...numeros, ...grupos];
}

/** ¿Por qué no se podría enviar? null si el canal está listo. */
export function motivoNoListo(alerta) {
  if (alerta.canal === 'web') {
    if (!webHabilitado()) return 'WhatsApp Web está deshabilitado en este servidor';
    if (estadoWeb().estado !== 'CONECTADO') return 'WhatsApp Web no está conectado';
  } else {
    if (!metaConfigurado()) return 'La API oficial de WhatsApp no está configurada en este servidor';
    if (!alerta.plantilla) return 'Falta el nombre de la plantilla de WhatsApp';
  }
  if (!destinos(alerta).length) return 'No hay números ni grupos de WhatsApp configurados';
  return null;
}

/**
 * Envía los mensajes a cada destino por el canal configurado.
 * Devuelve { enviados, destinos, errores, registros } — registros va a secop_envios.
 */
export async function enviarMensajes(alerta, mensajes) {
  const motivo = motivoNoListo(alerta);
  if (motivo) throw new Error(motivo);
  const canal = alerta.canal === 'web' ? 'web' : 'meta';
  const lista = destinos(alerta);

  let enviados = 0;
  const errores = [];
  const registros = [];
  for (const d of lista) {
    for (const m of mensajes) {
      const base = { canal, destino: d.id, destinoNombre: d.nombre, destinoTipo: d.tipo, procesoId: m.procesoId, tipo: m.tipo };
      try {
        const messageId = canal === 'web'
          ? await enviarTextoWeb(d.id, m.texto)
          : await enviarPlantilla({ to: d.id, plantilla: alerta.plantilla, idioma: alerta.idioma || 'es', parametros: [m.texto] });
        enviados++;
        registros.push({ ...base, plantilla: canal === 'meta' ? alerta.plantilla : null, messageId, ok: true, error: null });
      } catch (e) {
        errores.push(`${d.nombre}: ${e.message}`);
        registros.push({ ...base, plantilla: canal === 'meta' ? alerta.plantilla : null, messageId: null, ok: false, error: e.message });
        break; // si falla un destino, no insistir con el resto de sus mensajes
      }
      await esperar(canal === 'web' ? PAUSA_WEB_MS : PAUSA_META_MS);
    }
  }
  return { enviados, destinos: lista.length, errores, registros };
}

/** Avisa de inmediato los procesos de puntaje alto (revisión de cada hora). */
export function enviarUrgentes(alerta, procesos) {
  return enviarMensajes(alerta, alerta.canal === 'web'
    ? mensajesWeb(procesos, alerta.maxProcesosWeb)
    : mensajesMeta(procesos, alerta.maxMensajes));
}

/** Un mismo texto corto a todos los destinos (el resumen del aviso diario). */
export const enviarTexto = (alerta, texto, tipo = 'aviso') => enviarMensajes(alerta, [{
  procesoId: null, tipo, texto: alerta.canal === 'web' ? texto : parametroSeguro(texto),
}]);

export function enviarPrueba(alerta) {
  const texto = alerta.canal === 'web'
    ? '🟠 *Radar SECOP · Geniality*\nMensaje de prueba: las alertas por WhatsApp Web están funcionando.'
    : parametroSeguro('mensaje de prueba. Si lo recibe, las alertas de WhatsApp del Radar SECOP están funcionando.');
  return enviarMensajes(alerta, [{ procesoId: null, tipo: 'prueba', texto }]);
}
