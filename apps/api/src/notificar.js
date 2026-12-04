// Envío de alertas por WhatsApp por uno de dos canales (alerta.canal):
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

/** Nuevos sin los que ya cerraron (siguen en la Bandeja), de mayor a menor puntaje. */
function nuevosVigentes(nuevos) {
  const ahora = Date.now();
  return nuevos
    .filter((p) => !p.cierre || fechaColombia(p.cierre).getTime() > ahora)
    .sort((a, b) => b.puntaje - a.puntaje);
}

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

// urgente: revisión de cada hora, solo lo de puntaje alto.
export function mensajesMeta({ nuevos, porCerrar }, maximo = 10, { urgente = false } = {}) {
  const mensajes = porCerrar.map((p) => ({ procesoId: p.id, tipo: 'cierre', texto: lineaProceso(p, '⏰ Cierra en menos de 48 h: ') }));
  const vigentes = nuevosVigentes(nuevos);
  const cupo = Math.max(0, maximo - mensajes.length);
  for (const p of vigentes.slice(0, cupo)) {
    mensajes.push({ procesoId: p.id, tipo: urgente ? 'urgente' : 'nuevo', texto: lineaProceso(p, urgente ? '🔥 Alta afinidad: ' : '') });
  }
  const restantes = vigentes.length - Math.min(cupo, vigentes.length);
  if (restantes > 0) {
    const web = process.env.WEB_URL ? ` ${process.env.WEB_URL}` : '';
    mensajes.push({
      procesoId: null,
      tipo: 'resumen',
      texto: parametroSeguro(`hay ${restantes} oportunidad${restantes === 1 ? '' : 'es'} nueva${restantes === 1 ? '' : 's'} más en la Bandeja del Radar SECOP.${web}`),
    });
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

export function mensajesWeb({ nuevos, porCerrar }, maximo = 15, { urgente = false } = {}) {
  const vigentes = nuevosVigentes(nuevos);
  const incluidos = vigentes.slice(0, maximo);
  const restantes = vigentes.length - incluidos.length;
  const minima = vigentes.filter((p) => p.modalidad === 'Mínima cuantía').length;
  if (urgente && !vigentes.length) return [];

  const partes = [[
    urgente ? '🔥 *Radar SECOP · Alta afinidad*' : '🟠 *Radar SECOP · Geniality*',
    `${vigentes.length} oportunidad${vigentes.length === 1 ? '' : 'es'} nueva${vigentes.length === 1 ? '' : 's'}`
      + (urgente ? ' con puntaje alto' : '')
      + (minima ? ` (${minima} de mínima cuantía, sin RUP)` : '')
      + (porCerrar.length ? ` · ${porCerrar.length} en seguimiento por cerrar` : ''),
  ].join('\n')];
  if (porCerrar.length) {
    partes.push('⏰ *Cierran en menos de 48 h*');
    for (const p of porCerrar) partes.push(bloqueWeb(p));
  }
  if (incluidos.length && !urgente) {
    partes.push(`🆕 *Nuevas, de mayor a menor puntaje*${restantes > 0 ? ` (top ${incluidos.length})` : ''}`);
  }
  if (incluidos.length) {
    for (const p of incluidos) partes.push(bloqueWeb(p));
  }
  partes.push([
    restantes > 0 ? `… y ${restantes} más en la Bandeja del radar.` : '',
    process.env.WEB_URL ? `Radar: ${process.env.WEB_URL}` : '',
    '_Confirme requisitos y hora de cierre en SECOP II._',
  ].filter(Boolean).join('\n'));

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

/** Arma y envía la alerta (la del día o, con urgente, la de cada hora) por el canal configurado. */
export function enviarAlerta(alerta, contenido, opciones = {}) {
  const mensajes = alerta.canal === 'web'
    ? mensajesWeb(contenido, alerta.maxProcesosWeb, opciones)
    : mensajesMeta(contenido, alerta.maxMensajes, opciones);
  // Solo había procesos que ya cerraron: nada que avisar.
  if (!mensajes.length) return Promise.resolve({ enviados: 0, destinos: 0, errores: [], registros: [] });
  return enviarMensajes(alerta, mensajes);
}

export function enviarPrueba(alerta) {
  const texto = alerta.canal === 'web'
    ? '🟠 *Radar SECOP · Geniality*\nMensaje de prueba: las alertas por WhatsApp Web están funcionando.'
    : parametroSeguro('mensaje de prueba. Si lo recibe, las alertas de WhatsApp del Radar SECOP están funcionando.');
  return enviarMensajes(alerta, [{ procesoId: null, tipo: 'prueba', texto }]);
}
