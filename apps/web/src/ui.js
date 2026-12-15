// Utilidades de interfaz que comparten las secciones.
import { pesos } from '@secop/shared';

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const plegar = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Datos que usan varias secciones: configuración, información del servidor y usuario. */
export const estado = { ajustes: null, info: null };

export const lineaPorId = (id) => estado.ajustes.vigilancia.lineas.find((l) => l.id === id);
export const chipLinea = (id) => {
  const l = lineaPorId(id);
  return `<span class="chip linea" style="--c:${esc(l?.color || '#495057')}">${esc(l?.nombre || id)}</span>`;
};

let toastTimer;
export function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 7000 : 3500);
}

// ---------- tooltip (al pasar el cursor o con el teclado) ----------
const tooltip = $('#tooltip');
function ubicar(x, y) {
  tooltip.style.left = `${Math.max(8, Math.min(x, window.innerWidth - tooltip.offsetWidth - 8))}px`;
  tooltip.style.top = `${Math.max(8, Math.min(y, window.innerHeight - tooltip.offsetHeight - 8))}px`;
}
export function activarTooltip(contenedor) {
  const mostrar = (el, x, y) => { tooltip.innerHTML = el.dataset.tip; tooltip.hidden = false; ubicar(x, y); };
  const ocultar = () => { tooltip.hidden = true; };
  contenedor.addEventListener('mousemove', (e) => {
    const f = e.target.closest('[data-tip]');
    if (f) mostrar(f, e.clientX + 14, e.clientY + 14); else ocultar();
  });
  contenedor.addEventListener('mouseleave', ocultar);
  contenedor.addEventListener('focusin', (e) => {
    const f = e.target.closest('[data-tip]');
    if (!f) return;
    const r = f.getBoundingClientRect();
    mostrar(f, r.left, r.bottom + 6);
  });
  contenedor.addEventListener('focusout', ocultar);
}

/** Opciones de un select con conteo, conservando lo elegido aunque ya no haya datos. pares: [valor, etiqueta] */
export function opcionesConConteo(sel, total, pares, etiquetaTodos) {
  const actual = sel.value;
  const conteo = new Map();
  for (const [v, texto] of pares) if (v) conteo.set(v, { texto, n: (conteo.get(v)?.n || 0) + 1 });
  if (actual && !conteo.has(actual)) conteo.set(actual, { texto: sel.selectedOptions[0]?.dataset.texto || actual, n: 0 });
  sel.innerHTML = `<option value="">${esc(etiquetaTodos)} (${total})</option>`
    + [...conteo].sort((a, b) => a[1].texto.localeCompare(b[1].texto, 'es'))
      .map(([v, { texto, n }]) => `<option value="${esc(v)}" data-texto="${esc(texto)}">${esc(texto)} (${n})</option>`).join('');
  sel.value = actual;
}

/** Descarga un CSV que Excel en español abre bien: separado por punto y coma y con BOM. */
export function descargarCsv(nombre, encabezados, filas) {
  const celda = (v) => {
    let t = String(v ?? '').replace(/\s+/g, ' ').trim();
    if (typeof v !== 'number' && /^[=+\-@]/.test(t)) t = `'${t}`; // que Excel no lo tome como fórmula
    return /[;"]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const texto = [encabezados, ...filas].map((f) => f.map(celda).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿', texto], { type: 'text/csv;charset=utf-8' }));
  a.download = nombre;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

const ETIQUETA_AVANCE = {
  adjudicado: 'Ya adjudicado', evaluacion: 'En evaluación: ofertas cerradas', cancelado: 'Cancelado', suspendido: 'Suspendido',
};
export function avanceHtml(a) {
  if (!a) return '';
  const partes = [ETIQUETA_AVANCE[a.estado] || a.estado];
  if (a.proveedor) partes.push(`a ${a.proveedor}`);
  if (a.valor) partes.push(`por ${pesos(a.valor)}`);
  const docs = (a.documentos || []).slice(0, 3).map((d) => (d.url
    ? `<a href="${esc(d.url)}" target="_blank" rel="noopener" title="Puede pedir captcha en SECOP">${esc(d.nombre)}</a>`
    : esc(d.nombre))).join(' · ');
  return `<div class="avance avance-${esc(a.estado)}" title="Según ${a.fuente === 'documentos' ? 'los documentos publicados en SECOP' : 'el estado en los datos abiertos de SECOP'} (${esc(a.razon)})">
    <b>${esc(partes.join(' '))}</b>${docs ? `<span class="docs">${docs}</span>` : ''}</div>`;
}
