// Aviso diario: correo con el resumen (sección 6 de la especificación) y, como segundo canal,
// un mensaje corto por WhatsApp con los conteos y el enlace al tablero.
import {
  diaColombia, enlaceDirectoSecop, enlaceSecop, ETIQUETA_ESTADO, fechaColombia, fechaUtc, habilesEntre, pesosCompletos,
} from '@secop/shared';
import { correoConfigurado, enviarCorreo } from './correo.js';
import { enviarTexto, motivoNoListo } from './notificar.js';
import {
  getAjustes, getUltimaConsulta, marcarAvisados, marcarPlazosAvisados, plazosCerradosPendientes, procesosActivos, registrarEnvios,
} from './store.js';
import { cierraEn, enriquecer } from './vigilancia.js';

const MAX_LISTA = 15;
const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const n = (cantidad, uno, varios) => `${cantidad} ${cantidad === 1 ? uno : varios}`;
const zona = { timeZone: 'America/Bogota' };
const fechaLarga = (d) => d.toLocaleDateString('es-CO', { ...zona, weekday: 'long', day: 'numeric', month: 'long' });
const fechaHora = (d) => d.toLocaleString('es-CO', { ...zona, weekday: 'long', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

const tablero = () => (process.env.WEB_URL || '').replace(/\/+$/, '');
const enlaceVista = (vista) => `${tablero()}/#${vista}`;
const enlaceFicha = (p) => `${tablero()}/#proceso/${encodeURIComponent(p.id)}`;

/** Reúne lo que va en el aviso. `error`: por qué falló la consulta de hoy, si falló. */
export async function reunirAviso({ error = null, ahora = Date.now() } = {}) {
  const [{ vigilancia: cfg, alerta }, activos, plazosCerrados, consulta] = await Promise.all([
    getAjustes(), procesosActivos(), plazosCerradosPendientes(), getUltimaConsulta(),
  ]);
  const abiertos = activos.map((p) => enriquecer(p, cfg, ahora)).filter((p) => p.abierto);
  const porPuntaje = (a, b) => b.puntaje - a.puntaje;
  const porCierre = (a, b) => String(a.cierre).localeCompare(String(b.cierre));
  const nuevos = abiertos.filter((p) => p.estadoInterno === 'nuevo' && p.avisoPendiente).sort(porPuntaje);
  return {
    cfg,
    alerta,
    ahora,
    error,
    consulta,
    nuevos,
    // Se marcan como avisados también los que cerraron mientras esperaban: ya no hay nada que avisar.
    pendientes: activos.filter((p) => p.avisoPendiente).map((p) => p.id),
    cierran: abiertos.filter((p) => ['nuevo', 'revisar', 'interesante'].includes(p.estadoInterno) && cierraEn(p, cfg.cierranProntoHoras, ahora)).sort(porCierre),
    cortos: nuevos.filter((p) => p.plazoCorto).sort(porCierre),
    plazosCerrados,
  };
}

/** Aviso de atraso si el proceso más reciente de datos.gov.co tiene 2 días hábiles o más. */
export function textoAtraso(consulta, ahora = Date.now()) {
  const ultima = fechaUtc(consulta?.ultimaPublicacion);
  if (!ultima) return '';
  const atraso = habilesEntre(diaColombia(ultima), diaColombia(ahora));
  return atraso >= 2
    ? `Los datos abiertos van atrasados: lo más reciente es del ${fechaLarga(ultima)} (${atraso} días hábiles). Para plazos muy cortos, revise también SECOP II.`
    : '';
}

export function armarAviso({ cfg, ahora, error, consulta, nuevos, cierran, cortos, plazosCerrados }) {
  const hoy = fechaLarga(new Date(ahora));
  const horas = cfg.cierranProntoHoras;
  const conteos = [
    nuevos.length ? n(nuevos.length, 'nuevo', 'nuevos') : 'Sin procesos nuevos',
    ...(cierran.length ? [`${n(cierran.length, 'cierra', 'cierran')} en ${horas} h`] : []),
    ...(cortos.length ? [n(cortos.length, 'plazo corto', 'plazos cortos')] : []),
  ].join(' · ');
  const asunto = error ? 'SECOP hoy · La consulta falló' : `SECOP hoy · ${conteos}`;

  const porLinea = cfg.lineas
    .map((l) => ({ l, cantidad: nuevos.filter((p) => p.lineas.some((x) => x.id === l.id)).length }))
    .filter((x) => x.cantidad);
  const lugar = (p) => `${p.entidad}${p.departamento ? ` (${p.departamento})` : ''}`;
  const cierre = (p) => `Cierra ${fechaHora(fechaColombia(p.cierre))}`;
  const secop = (p) => (enlaceDirectoSecop(p.url)
    ? { url: p.url, texto: 'Ver en SECOP' }
    : { url: enlaceSecop(p), texto: `Buscar en SECOP la ref. ${p.referencia || p.idSecop || p.id}` });
  const situacion = (p) => `Estado: ${ETIQUETA_ESTADO[p.estadoInterno]} · Responsable: ${p.responsable || 'sin asignar'}`;
  const plazo = (p) => `${n(p.diasOtorgados, 'día hábil', 'días hábiles')} para ofertar`;

  const intro = error
    ? `La consulta a SECOP de hoy, ${hoy}, falló: ${error}. Lo que sigue sale de lo último que se pudo guardar.`
    : nuevos.length
      ? `Buenos días. Esto es lo que encontramos hoy, ${hoy}.`
      : `Buenos días. Hoy, ${hoy}, no hay procesos nuevos en nuestras líneas. El sistema consultó SECOP sin problemas.`;
  const atraso = textoAtraso(consulta, ahora);
  const cerrados = plazosCerrados.length
    ? `${n(plazosCerrados.length, 'proceso más dio', 'procesos más dieron')} ${n(cfg.plazoCortoDias, 'día hábil', 'días hábiles')} o menos y ya había${plazosCerrados.length === 1 ? '' : 'n'} cerrado cuando ${plazosCerrados.length === 1 ? 'apareció' : 'aparecieron'} en datos abiertos. Quedan en el registro de plazos cortos.`
    : '';

  // ----- HTML (tablas y estilos en línea: es lo que entienden los clientes de correo) -----
  const a = (url, texto) => `<a href="${esc(url)}" style="color:#0056b3">${esc(texto)}</a>`;
  const seccion = (titulo, cuerpo) => `<h2 style="font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:#5c636a;margin:26px 0 8px">${esc(titulo)}</h2>${cuerpo}`;
  const item = (p, { numero = null, extra = '' } = {}) => {
    const s = secop(p);
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #dee2e6"><tr>
      ${numero === null ? '' : `<td width="52" valign="top" style="padding:12px 12px 12px 0"><div style="background:#fff4e6;color:#8a4100;font-weight:700;font-size:18px;text-align:center;border-radius:8px;padding:8px 0">${p.puntaje}</div></td>`}
      <td valign="top" style="padding:12px 0;font-size:14px;line-height:1.5">
        <b>${esc(p.nombre)}</b><br>
        <span style="color:#5c636a">${esc(lugar(p))}</span> · ${esc(pesosCompletos(p.precioBase))}<br>
        ${esc(cierre(p))}${extra ? `<br>${esc(extra)}` : ''}<br>
        ${a(enlaceFicha(p), 'Ver ficha')} · ${a(s.url, s.texto)}
      </td></tr></table>`;
  };
  const lista = (procesos, opciones, vista) => procesos.slice(0, MAX_LISTA).map((p) => item(p, opciones(p))).join('')
    + (procesos.length > MAX_LISTA ? `<p style="font-size:14px">… y ${a(enlaceVista(vista), `${procesos.length - MAX_LISTA} más en el tablero`)}</p>` : '');
  const caja = (texto, fondo, borde) => `<p style="background:${fondo};border:1px solid ${borde};border-radius:8px;padding:10px 12px;font-size:14px">${esc(texto)}</p>`;
  const destacados = nuevos.slice(0, cfg.aviso.destacados);
  const tituloDestacados = nuevos.length > destacados.length ? `Los ${destacados.length} con mayor prioridad` : 'Por prioridad';

  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#f6f7f9;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#212529">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:20px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fff;border:1px solid #dee2e6;border-radius:10px"><tr><td style="padding:22px 24px">
    ${error ? caja(intro, '#fff0f0', '#ffc9c9') : `<p style="font-size:15px;margin:0">${esc(intro)}</p>`}
    ${atraso ? caja(atraso, '#fff9db', '#ffe066') : ''}
    ${porLinea.length ? seccion('Nuevos por línea', `<p style="font-size:14px;line-height:1.7;margin:0">${porLinea.map(({ l, cantidad }) => `${esc(l.nombre)}: <b>${cantidad}</b>`).join(' · ')}</p>`) : ''}
    ${destacados.length ? seccion(tituloDestacados, destacados.map((p, i) => item(p, { numero: i + 1 })).join('')) : ''}
    ${cierran.length ? seccion(`Cierran en las próximas ${horas} horas`, lista(cierran, (p) => ({ extra: situacion(p) }), 'por-cerrar')) : ''}
    ${cortos.length || cerrados ? seccion('Plazo corto', lista(cortos, (p) => ({ extra: plazo(p) }), 'hoy') + (cerrados ? `<p style="font-size:14px;color:#5c636a">${esc(cerrados)}</p>` : '')) : ''}
    <p style="margin:26px 0 4px"><a href="${esc(enlaceVista('hoy'))}" style="background:#c25e06;color:#fff;text-decoration:none;font-weight:600;padding:11px 20px;border-radius:8px;display:inline-block">Abrir el tablero</a></p>
  </td></tr></table></td></tr></table></body></html>`;

  // ----- Texto plano -----
  const itemTexto = (p, marca, extra) => [
    `${marca} ${p.nombre}`, `   ${lugar(p)} · ${pesosCompletos(p.precioBase)}`, `   ${cierre(p)}`, ...(extra ? [`   ${extra}`] : []),
    `   Ficha: ${enlaceFicha(p)}`, `   ${secop(p).texto}: ${secop(p).url}`,
  ].join('\n');
  const texto = [
    intro,
    atraso,
    porLinea.length && `NUEVOS POR LÍNEA\n${porLinea.map(({ l, cantidad }) => `${l.nombre}: ${cantidad}`).join('\n')}`,
    destacados.length && `${tituloDestacados.toUpperCase()}\n${destacados.map((p, i) => itemTexto(p, `${i + 1}. [${p.puntaje}]`)).join('\n')}`,
    cierran.length && `CIERRAN EN LAS PRÓXIMAS ${horas} HORAS\n${cierran.slice(0, MAX_LISTA).map((p) => itemTexto(p, '·', situacion(p))).join('\n')}`,
    (cortos.length || cerrados) && `PLAZO CORTO\n${[...cortos.slice(0, MAX_LISTA).map((p) => itemTexto(p, '·', plazo(p))), cerrados].filter(Boolean).join('\n')}`,
    `Abrir el tablero: ${enlaceVista('hoy')}`,
  ].filter(Boolean).join('\n\n');

  return { asunto, html, texto, whatsapp: `${asunto}. Tablero: ${enlaceVista('hoy')}` };
}

const registro = (canal, destino, ok, extra = {}) => ({
  canal, destino, destinoNombre: destino, destinoTipo: canal, procesoId: null, tipo: 'aviso', plantilla: null, messageId: null, ok, error: null, ...extra,
});

/**
 * Envía el aviso del día. Los nuevos dejan de estar pendientes solo si el correo salió (o, si no
 * hay correo configurado, si salió el WhatsApp): lo que falle hoy va en el aviso de mañana.
 */
export async function enviarAviso({ error = null } = {}) {
  const datos = await reunirAviso({ error });
  const { cfg, alerta } = datos;
  const { asunto, html, texto, whatsapp } = armarAviso(datos);
  const errores = [];
  const registros = [];
  const conCorreo = cfg.aviso.correos.length > 0;
  let correoOk = false;
  let whatsappOk = false;

  if (conCorreo) {
    try {
      const id = await enviarCorreo({ para: cfg.aviso.correos, asunto, html, texto });
      correoOk = true;
      registros.push(...cfg.aviso.correos.map((c) => registro('correo', c, true, { messageId: id })));
    } catch (e) {
      errores.push(`Correo: ${e.message}`);
      registros.push(...cfg.aviso.correos.map((c) => registro('correo', c, false, { error: e.message })));
    }
  } else errores.push('Correo: no hay destinatarios configurados');

  if (cfg.aviso.whatsapp) {
    const motivo = motivoNoListo(alerta);
    if (!motivo) {
      try {
        const r = await enviarTexto(alerta, conCorreo && !correoOk ? `${whatsapp} (El correo de hoy no salió.)` : whatsapp);
        whatsappOk = r.enviados > 0;
        registros.push(...r.registros);
        errores.push(...r.errores.map((e) => `WhatsApp: ${e}`));
      } catch (e) { errores.push(`WhatsApp: ${e.message}`); }
    }
  }

  if (registros.length) await registrarEnvios(registros);
  if (correoOk || (!conCorreo && whatsappOk)) {
    await marcarAvisados(datos.pendientes);
    await marcarPlazosAvisados(datos.plazosCerrados.map((p) => p.id));
  }
  return { asunto, correoOk, whatsappOk, errores };
}

/** El aviso tal como saldría ahora, sin enviarlo ni marcar nada. */
export async function vistaPrevia() {
  const { asunto, html } = armarAviso(await reunirAviso());
  return { asunto, html, correo: correoConfigurado() };
}

export async function enviarAvisoDePrueba(para) {
  const { asunto, html, texto } = armarAviso(await reunirAviso());
  return enviarCorreo({ para: [para], asunto: `[Prueba] ${asunto}`, html, texto });
}

/** Alerta al responsable técnico. Si no hay a quién o el correo falla, al menos queda en el registro del servidor. */
export async function avisarFalla(que, error) {
  console.error(`[falla] ${que}: ${error}`);
  const { vigilancia } = await getAjustes();
  const para = vigilancia.aviso.responsableTecnico;
  if (!para) return console.error('[falla] No hay responsable técnico configurado');
  const texto = `${que} el ${fechaHora(new Date())}.\n\nDetalle: ${error}\n\nRevise los registros de la API en DigitalOcean y "Últimas consultas" en la configuración del tablero.`;
  try {
    await enviarCorreo({ para: [para], asunto: `Radar SECOP · ${que}`, texto, html: `<p style="white-space:pre-line;font-family:Arial,sans-serif">${esc(texto)}</p>` });
  } catch (e) { console.error('[falla] No se pudo avisar al responsable técnico:', e.message); }
}
