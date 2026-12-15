// Ficha de un proceso (sección 5.1 de la especificación).
import {
  BUSCADOR_SECOP, enlaceDirectoSecop, ESTADOS_INTERNOS, ETIQUETA_ESTADO, fechaColombia, fechaCorta, pesosCompletos,
} from '@secop/shared';
import { avanceHtml, chipLinea, esc } from './ui.js';

const n = (cantidad, uno, varios) => `${cantidad} ${cantidad === 1 ? uno : varios}`;
const habiles = (d) => n(d, 'día hábil', 'días hábiles');

export function cierreHtml(p) {
  const d = fechaColombia(p.cierre);
  if (!d) return '<span class="cierre">Sin fecha de cierre en datos abiertos</span>';
  const fecha = esc(fechaCorta(d));
  if (d <= Date.now()) return `<span class="cierre cierre-pasado">Cerró ${fecha}</span>`;
  const clase = p.diasCierre <= 2 ? 'cierre-urg' : p.diasCierre <= 5 ? 'cierre-pronto' : '';
  // Sin días hábiles por delante puede ser hoy o un fin de semana: ahí lo que orienta es la fecha.
  const cuenta = p.diasCierre === 0 ? 'Cierra ya' : `Cierra en ${habiles(p.diasCierre)}`;
  return `<span class="cierre ${clase}"><b>${cuenta}</b> · ${fecha}</span>`;
}

const detalleHtml = (p) => `<b>${p.puntaje} de 100</b><table>${(p.detallePuntaje || []).map((f) => `
  <tr><td>${esc(f.nombre)}<br><small>${esc(f.texto)}</small></td><td>${f.puntos} / ${f.maximo}</td></tr>`).join('')}</table>`;

export const puntajeHtml = (p) => `
  <button type="button" class="puntaje" data-tip="${esc(detalleHtml(p))}" aria-label="Puntaje ${p.puntaje} de 100. ${esc((p.detallePuntaje || []).map((f) => `${f.nombre}: ${f.puntos} de ${f.maximo}, ${f.texto}`).join('. '))}">
    <span class="n">${p.puntaje}</span><span class="t">prioridad</span></button>`;

export const enlaceSecopHtml = (p) => (enlaceDirectoSecop(p.url)
  ? `<a class="btn peq" href="${esc(p.url)}" target="_blank" rel="noopener">Ver en SECOP ↗</a>`
  : `<a class="btn peq" href="${esc(BUSCADOR_SECOP)}" target="_blank" rel="noopener" title="SECOP aún no publica el enlace directo: busque la referencia ${esc(p.referencia)}">Buscar en SECOP ↗</a>`);

function competencia(p) {
  const dato = (v, uno, varios) => (v === null || v === undefined ? null : n(v, uno, varios));
  return [
    dato(p.visualizaciones, 'visualización', 'visualizaciones'),
    dato(p.manifestaciones, 'interesado', 'interesados'),
    dato(p.respuestas, 'oferta', 'ofertas'),
  ].filter(Boolean).join(' · ') || 'Sin datos de competencia';
}

const FORMATO_CAMBIO = { Cierre: (v) => fechaCorta(fechaColombia(v)), Valor: pesosCompletos };
function ultimoCambio(p) {
  const c = p.cambios?.at(-1);
  if (!c) return '';
  const ver = (v) => (v === null || v === '' ? 'sin dato' : (FORMATO_CAMBIO[c.campo] || String)(v));
  return `<div class="cambio">Cambió en SECOP (${esc(fechaCorta(c.fecha, { conHora: false }))}): <b>${esc(c.campo)}</b> pasó de ${esc(ver(c.antes))} a ${esc(ver(c.despues))}${p.cambios.length > 1 ? ` · ${p.cambios.length} cambios en total` : ''}</div>`;
}

function historial(p) {
  const h = p.historial || [];
  if (!h.length) return '';
  const linea = (c) => `${fechaCorta(c.fecha)}: ${c.de ? `${ETIQUETA_ESTADO[c.de] || c.de} → ` : ''}${ETIQUETA_ESTADO[c.a] || c.a} (${c.por}${c.motivo ? `: ${c.motivo}` : ''})`;
  if (h.length === 1) return `<div class="historial">${esc(linea(h[0]))}</div>`;
  return `<details class="historial"><summary>${esc(linea(h.at(-1)))} · ${h.length} cambios de estado</summary>
    <ul>${h.slice(0, -1).reverse().map((c) => `<li>${esc(linea(c))}</li>`).join('')}</ul></details>`;
}

const opcionesEstado = (actual) => ESTADOS_INTERNOS.filter((e) => e !== 'vencido' || actual === 'vencido')
  .map((e) => `<option value="${e}" ${e === actual ? 'selected' : ''}>${ETIQUETA_ESTADO[e]}</option>`).join('');

/** modo: 'tablero' (con seguimiento) o 'buscar' (solo para traerlo al tablero). */
export function ficha(p, { modo = 'tablero', abierta = false } = {}) {
  const buscar = modo === 'buscar';
  const lugar = [p.ciudad, p.departamento].filter((x, i, l) => x && l.indexOf(x) === i).join(', ');
  const id = `f-${esc(p.id)}`;
  const coincide = [...new Set((p.lineas || []).flatMap((l) => l.por || []))].join(', ');
  return `
  <article class="ficha${p.abierto ? '' : ' cerrada'}" data-id="${esc(p.id)}">
    <div class="ficha-cabeza">
      <div class="chips">
        ${(p.lineas || []).map((l) => chipLinea(l.id)).join('') || '<span class="chip">Sin línea</span>'}
        ${p.plazoCorto ? '<span class="chip alerta">⚠ Plazo corto</span>' : ''}
        ${p.motivoFuera ? `<span class="chip excl">${esc(p.motivoFuera)}</span>` : ''}
      </div>
      <h3>${esc(p.nombre)}</h3>
      <div class="meta">${esc(p.entidad)}${lugar ? ` · ${esc(lugar)}` : ''}</div>
      <div class="clave">
        <span class="valor">${esc(pesosCompletos(p.precioBase))}</span>
        ${cierreHtml(p)}
        ${p.diasOtorgados === null || p.diasOtorgados === undefined ? '' : `<span class="${p.plazoCorto ? 'cierre-urg' : ''}">La entidad dio ${habiles(p.diasOtorgados)}</span>`}
      </div>
      ${avanceHtml(p.avance)}
      ${ultimoCambio(p)}
    </div>
    ${puntajeHtml(p)}
    <div class="ficha-cuerpo">
      <div class="datos">
        <span>${esc(competencia(p))}</span>
        <span>${esc(p.modalidad)}</span>
        ${p.duracion ? `<span>Duración: ${esc(p.duracion)}</span>` : ''}
        ${p.codigos?.length ? `<span title="${esc(p.codigos.join(', '))}">UNSPSC: ${esc(p.codigos.slice(0, 4).join(', '))}${p.codigos.length > 4 ? ` y ${p.codigos.length - 4} más` : ''}</span>` : ''}
        <span>Ref. ${esc(p.referencia || p.id)}</span>
      </div>
      ${p.descripcion && p.descripcion !== p.nombre ? `<details class="descripcion" ${abierta ? 'open' : ''}><summary><span>${esc(p.descripcion)}</span></summary></details>` : ''}
      ${coincide ? `<div class="coincide">Coincide por: ${esc(coincide)}</div>` : ''}
    </div>
    <div class="acc">
      ${buscar ? '<button type="button" class="btn peq primario" data-acc="traer">Traer al tablero</button>' : `
      <div class="campo"><label for="${id}-e">Estado</label><select id="${id}-e" data-campo="estadoInterno">${opcionesEstado(p.estadoInterno)}</select></div>
      <div class="campo"><label for="${id}-r">Responsable</label><input id="${id}-r" data-campo="responsable" list="responsables" value="${esc(p.responsable)}" placeholder="Sin asignar"></div>
      <div class="campo notas"><label for="${id}-n">Notas</label><textarea id="${id}-n" data-campo="notas" rows="1" placeholder="Requisitos, contacto…">${esc(p.notas)}</textarea></div>`}
      <div class="enlaces">${enlaceSecopHtml(p)}${buscar || abierta ? '' : `<a class="btn peq" href="#proceso/${encodeURIComponent(p.id)}">Abrir ficha</a>`}</div>
    </div>
    ${buscar ? '' : historial(p)}
  </article>`;
}
