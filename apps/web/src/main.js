// Radar SECOP · interfaz
import './styles.css';
import { onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import {
  BUSCADOR_SECOP, DEPARTAMENTOS, ETIQUETA_ESTADO, enlaceDirectoSecop, enlaceSecop, fechaColombia, fechaCorta, fechaUtc, pesos,
} from '@secop/shared';
import { auth } from './firebase.js';
import { api } from './api.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const DIAS_SEMANA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const TABS = ['bandeja', 'buscar', 'seguimiento', 'metricas', 'panorama', 'config'];

const estado = { ajustes: null, info: null, busqueda: [], bandeja: [], seguimiento: [] };

// ---------- utilidades ----------
const esc = (s = '') => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let toastTimer;
function toast(msg, error = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${error ? ' error' : ''}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, error ? 7000 : 3500);
}

const fechaCol = fechaColombia;
const fmtFecha = (d, conHora = true) => fechaCorta(d, { conHora });

function cierreHtml(iso) {
  const d = fechaCol(iso);
  if (!d) return '<span title="El dataset abierto no trae la fecha de cierre de este proceso: confírmela en SECOP">Cierre: ver en SECOP</span>';
  const horas = (d - Date.now()) / 3.6e6;
  let cls = '';
  let extra = '';
  if (horas < 0) { cls = 'cierre-pasado'; extra = ' (ya cerró)'; } else if (horas < 24) { cls = 'cierre-urg'; extra = ` (en ${Math.max(1, Math.round(horas))} h)`; } else if (horas < 72) { cls = 'cierre-pronto'; extra = ` (en ${Math.round(horas / 24)} días)`; }
  return `<span class="${cls}">Cierre: ${esc(fmtFecha(d))}${extra}</span>`;
}

const cierreMs = (p) => fechaCol(p.cierre)?.getTime() ?? Infinity;

// ¿Ya no está disponible? (adjudicado, en evaluación o cancelado según SECOP o sus documentos)
const ETIQUETA_AVANCE = {
  adjudicado: 'Ya adjudicado',
  evaluacion: 'En evaluación: ofertas cerradas',
  cancelado: 'Cancelado',
  suspendido: 'Suspendido',
};
function avanceHtml(a) {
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

// ---------- tarjetas ----------
function tarjeta(p, { modo }) {
  const acciones = modo === 'buscar'
    ? `<button class="btn peq primario" data-acc="seguir">Seguir</button>`
    : `<button class="btn peq primario" data-acc="interesante">Interesante</button>
       <button class="btn peq" data-acc="cotizando">Cotizando</button>
       <button class="btn peq peligro" data-acc="descartado">Descartar</button>`;
  return `
  <article class="tarjeta${p.excluidoPor || p.avance ? ' excluida' : ''}" data-id="${esc(p.id)}">
    <div>
      <h3>${esc(p.nombre)}</h3>
      ${avanceHtml(p.avance)}
      <div class="meta">${esc(p.entidad)}${p.departamento ? ` · ${esc(p.departamento)}` : ''}${p.ciudad && p.ciudad !== p.departamento ? `, ${esc(p.ciudad)}` : ''}</div>
      ${p.descripcion && p.descripcion !== p.nombre ? `<div class="desc">${esc(p.descripcion)}</div>` : ''}
      <div class="datos">
        <span>${esc(p.modalidad)}</span>
        <span><b>${esc(pesos(p.precioBase))}</b></span>
        ${cierreHtml(p.cierre)}
        <span>Publicado: ${esc(fmtFecha(fechaUtc(p.publicado), false))}</span>
        ${p.duracion ? `<span>Duración: ${esc(p.duracion)}</span>` : ''}
        <span>Fase: ${esc(p.fase || p.estado)}</span>
      </div>
      <div class="chips">
        ${(p.perfiles || []).map((x) => `<span class="chip perfil">${esc(x.nombre)}</span>`).join('')}
        ${(p.palabras || []).map((x) => `<span class="chip">${esc(x)}</span>`).join('')}
        ${p.excluidoPor ? `<span class="chip excl">Excluido por "${esc(p.excluidoPor)}"</span>` : ''}
      </div>
    </div>
    <div class="puntaje" title="Afinidad con Geniality según los perfiles"><div class="n">${p.puntaje ?? 0}</div><div class="t">puntaje</div></div>
    <div class="acc">
      ${acciones}
      ${enlaceDirectoSecop(p.url)
    ? `<a class="btn peq" href="${esc(p.url)}" target="_blank" rel="noopener">Abrir en SECOP ↗</a>`
    : `<a class="btn peq" href="${esc(BUSCADOR_SECOP)}" target="_blank" rel="noopener" title="SECOP aún no publica el enlace directo: busque la referencia">Buscar en SECOP ↗</a>`}
      <span class="ayuda" style="margin:0">${esc(p.referencia || p.id)}</span>
    </div>
  </article>`;
}

// ---------- pestañas ----------
function activarTab(nombre) {
  $$('.pestanas button').forEach((b) => b.classList.toggle('activa', b.dataset.tab === nombre));
  $$('.tab').forEach((t) => t.classList.toggle('activa', t.id === `tab-${nombre}`));
  history.replaceState(null, '', `#${nombre}`);
  if (nombre === 'bandeja') cargarBandeja();
  if (nombre === 'seguimiento') cargarSeguimiento();
  if (nombre === 'config') { pintarConfig(); cargarEjecuciones(); }
  if (nombre === 'metricas') cargarMetricas();
  if (nombre === 'panorama' && !$('#panorama-res').innerHTML.trim()) $('#form-panorama').requestSubmit();
}
$$('.pestanas button').forEach((b) => b.addEventListener('click', () => activarTab(b.dataset.tab)));

// ---------- estado general ----------
async function cargarInfo() {
  estado.info = await api('/api/estado');
  const c = estado.info.conteo || {};
  $('#cnt-nuevo').textContent = c.nuevo || '';
  const enSeg = ['interesante', 'cotizando', 'ofertado'].reduce((s, k) => s + (c[k] || 0), 0);
  $('#cnt-seg').textContent = enSeg || '';
}

async function cargarFrescura() {
  try {
    const { ultimaPublicacion } = await api('/api/dataset');
    const d = fechaUtc(ultimaPublicacion);
    const horas = (Date.now() - d) / 3.6e6;
    const el = $('#frescura');
    el.textContent = `Datos abiertos al ${fmtFecha(d)}`;
    el.classList.toggle('vieja', horas > 36);
    el.title = `Proceso más reciente en datos.gov.co. Los datos abiertos llegan con retraso (${Math.round(horas)} h ahora): para procesos de hoy, revise también SECOP II directamente.`;
  } catch {
    $('#frescura').textContent = 'Datos: sin conexión';
  }
}

// ---------- BANDEJA ----------
async function cargarBandeja() {
  const cont = $('#lista-bandeja');
  cont.innerHTML = '<div class="cargando">Cargando…</div>';
  try {
    const [nuevos, todos] = await Promise.all([api('/api/procesos?estado=nuevo'), api('/api/procesos')]);
    estado.bandeja = nuevos;
    estado.seguimiento = todos;
    pintarKpis();
    pintarBandeja();
  } catch (e) {
    cont.innerHTML = `<div class="vacio">${esc(e.message)}</div>`;
  }
}

function pintarKpis() {
  const todos = estado.seguimiento;
  const activos = todos.filter((p) => ['interesante', 'cotizando'].includes(p.estadoInterno));
  const ahora = Date.now();
  const cierran = activos.filter((p) => { const ms = cierreMs(p) - ahora; return ms > 0 && ms < 48 * 3.6e6; }).length;
  // Disponibles: sin adjudicación y sin fecha de cierre pasada
  const disponibles = estado.bandeja.filter((p) => !p.avance && cierreMs(p) > Date.now());
  const minima = disponibles.filter((p) => p.modalidad === 'Mínima cuantía').length;
  const ult = estado.info?.ultimaEjecucion;
  const kpi = (v, l, cls = '') => `<div class="kpi ${cls}"><div class="v">${v}</div><div class="l">${l}</div></div>`;
  $('#kpis').innerHTML = [
    kpi(disponibles.length, 'Nuevas sin revisar'),
    kpi(minima, 'De mínima cuantía (sin RUP)'),
    kpi(activos.length, 'Interesantes / cotizando'),
    kpi(cierran, 'Cierran en menos de 48 h', cierran ? 'alerta' : ''),
    kpi(ult ? fmtFecha(new Date(ult.inicio)) : '—', ult ? `Última revisión (${ult.nuevos} nuevas)` : 'Aún no se ha revisado', 'texto'),
  ].join('');
}

// ----- filtros y orden de la Bandeja (en el navegador, sobre lo ya cargado) -----
const plegarTxt = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const CLAVE_FILTROS = 'radar.filtrosBandeja';
const CAMPOS_FILTRO = ['orden-bandeja', 'fb-texto', 'fb-depto', 'fb-ciudad', 'fb-modalidad', 'fb-perfil', 'fb-cierre',
  'fb-publicado', 'fb-puntaje', 'fb-valor-min', 'fb-valor-max', 'ocultar-cerrados', 'fb-sin-valor', 'pag-tamano'];
const valorCampo = (id) => { const el = $(`#${id}`); return el.type === 'checkbox' ? el.checked : el.value; };

function guardarFiltros() {
  try { localStorage.setItem(CLAVE_FILTROS, JSON.stringify(Object.fromEntries(CAMPOS_FILTRO.map((id) => [id, valorCampo(id)])))); } catch { /* sin almacenamiento */ }
}
function restaurarFiltros() {
  let guardado = {};
  try { guardado = JSON.parse(localStorage.getItem(CLAVE_FILTROS) || '{}'); } catch { /* nada */ }
  for (const [id, v] of Object.entries(guardado)) {
    const el = $(`#${id}`);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else {
      el.value = v;
      // Selects que se llenan al cargar los datos: se aplica cuando existan sus opciones
      if (el.tagName === 'SELECT' && el.value !== v) el.dataset.pendiente = v;
    }
  }
}

/** Opciones de un select con conteo, conservando lo elegido aunque ya no haya datos. */
function opcionesConConteo(sel, todos, valores, etiquetaTodos) {
  const actual = sel.dataset.pendiente ?? sel.value;
  delete sel.dataset.pendiente;
  const conteo = new Map();
  for (const v of valores) if (v) conteo.set(v, (conteo.get(v) || 0) + 1);
  if (actual && !conteo.has(actual)) conteo.set(actual, 0);
  sel.innerHTML = `<option value="">${esc(etiquetaTodos)} (${todos})</option>`
    + [...conteo].sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join('');
  sel.value = actual || '';
}

const visiblesBase = () => {
  const ocultar = $('#ocultar-cerrados').checked;
  const ahora = Date.now();
  return estado.bandeja.filter((p) => !ocultar || (cierreMs(p) > ahora && !p.avance));
};

function pintarOpcionesBandeja() {
  const base = visiblesBase();
  opcionesConConteo($('#fb-depto'), base.length, base.map((p) => p.departamento || 'Sin departamento'), 'Todos');
  const depto = $('#fb-depto').value;
  const enDepto = depto ? base.filter((p) => (p.departamento || 'Sin departamento') === depto) : base;
  opcionesConConteo($('#fb-ciudad'), enDepto.length, enDepto.map((p) => p.ciudad || 'Sin ciudad'), 'Todas');
  opcionesConConteo($('#fb-modalidad'), base.length, base.map((p) => p.modalidad || 'Sin modalidad'), 'Todas');
  opcionesConConteo($('#fb-perfil'), base.length, base.flatMap((p) => (p.perfiles || []).map((x) => x.nombre)), 'Todos');
}

function filtrarBandeja() {
  const ahora = Date.now();
  const texto = plegarTxt($('#fb-texto').value.trim());
  const depto = $('#fb-depto').value;
  const ciudad = $('#fb-ciudad').value;
  const modalidad = $('#fb-modalidad').value;
  const perfil = $('#fb-perfil').value;
  const cierre = $('#fb-cierre').value;
  const dias = Number($('#fb-publicado').value) || 0;
  const puntaje = Number($('#fb-puntaje').value) || 0;
  const vMin = Number($('#fb-valor-min').value) || 0;
  const vMax = Number($('#fb-valor-max').value) || 0;
  const sinValor = $('#fb-sin-valor').checked;
  const horasCierre = { '48h': 48, '7d': 168, '15d': 360 }[cierre];

  return visiblesBase().filter((p) => {
    if (texto && !plegarTxt(`${p.nombre} ${p.entidad} ${p.descripcion} ${p.referencia}`).includes(texto)) return false;
    if (depto && (p.departamento || 'Sin departamento') !== depto) return false;
    if (ciudad && (p.ciudad || 'Sin ciudad') !== ciudad) return false;
    if (modalidad && (p.modalidad || 'Sin modalidad') !== modalidad) return false;
    if (perfil && !(p.perfiles || []).some((x) => x.nombre === perfil)) return false;
    if ((p.puntaje || 0) < puntaje) return false;
    if (vMin || vMax) {
      if (!p.precioBase) { if (!sinValor) return false; } else if ((vMin && p.precioBase < vMin) || (vMax && p.precioBase > vMax)) return false;
    }
    const c = cierreMs(p);
    if (cierre === 'con' && c === Infinity) return false;
    if (cierre === 'sin' && c !== Infinity) return false;
    if (horasCierre && !(c > ahora && c - ahora <= horasCierre * 3.6e6)) return false;
    if (dias && (fechaUtc(p.publicado)?.getTime() || 0) < ahora - dias * 86_400_000) return false;
    return true;
  });
}

function ordenarBandeja(lista) {
  const orden = $('#orden-bandeja').value;
  const ahora = Date.now();
  const pub = (p) => String(p.publicado || '');
  // Para ordenar por cierre: primero los que no han cerrado, luego los cerrados y al final los sin fecha.
  const grupoCierre = (p) => { const c = cierreMs(p); return c === Infinity ? 2 : c < ahora ? 1 : 0; };
  const cmp = {
    puntaje: (a, b) => (b.puntaje || 0) - (a.puntaje || 0),
    cierre: (a, b) => grupoCierre(a) - grupoCierre(b) || cierreMs(a) - cierreMs(b),
    'cierre-desc': (a, b) => grupoCierre(a) - grupoCierre(b) || cierreMs(b) - cierreMs(a),
    publicado: (a, b) => pub(b).localeCompare(pub(a)),
    'publicado-asc': (a, b) => pub(a).localeCompare(pub(b)),
    'valor-desc': (a, b) => (b.precioBase || 0) - (a.precioBase || 0),
    'valor-asc': (a, b) => (a.precioBase || Infinity) - (b.precioBase || Infinity),
    entidad: (a, b) => String(a.entidad).localeCompare(String(b.entidad), 'es'),
    ubicacion: (a, b) => String(a.departamento).localeCompare(String(b.departamento), 'es') || String(a.ciudad).localeCompare(String(b.ciudad), 'es'),
  }[orden] || ((a, b) => (b.puntaje || 0) - (a.puntaje || 0));
  // Desempate: mayor puntaje y luego más reciente
  return lista.sort((a, b) => cmp(a, b) || (b.puntaje || 0) - (a.puntaje || 0) || pub(b).localeCompare(pub(a)));
}

// Paginación (en el navegador): la página se reinicia al cambiar filtros u orden.
let paginaBandeja = 1;
const tamanoPagina = () => Number($('#pag-tamano').value) || 20;

/** Números de página con "…": 1 … 4 5 [6] 7 8 … 20 */
function numerosPagina(actual, total) {
  const ver = new Set([1, total, actual - 2, actual - 1, actual, actual + 1, actual + 2].filter((n) => n >= 1 && n <= total));
  const nums = [...ver].sort((a, b) => a - b);
  const salida = [];
  nums.forEach((n, i) => {
    if (i && n - nums[i - 1] > 1) salida.push(n - nums[i - 1] === 2 ? n - 1 : '…');
    salida.push(n);
  });
  return salida;
}

function pintarPaginacion(totalItems) {
  const nav = $('#pag-bandeja');
  const paginas = Math.max(1, Math.ceil(totalItems / tamanoPagina()));
  nav.hidden = totalItems <= 10; // con pocos no hace falta (el selector sigue disponible desde 11)
  if (nav.hidden) return;
  const desde = (paginaBandeja - 1) * tamanoPagina() + 1;
  const hasta = Math.min(totalItems, paginaBandeja * tamanoPagina());
  $('#pag-info').textContent = `${desde}–${hasta} de ${totalItems}`;
  const boton = (pag, texto, { actual = false, deshabilitado = false, etiqueta = '' } = {}) => `<button type="button" class="btn peq${actual ? ' primario' : ''}" data-pagina="${pag}" ${deshabilitado ? 'disabled' : ''} ${actual ? 'aria-current="page"' : ''} ${etiqueta ? `aria-label="${etiqueta}"` : ''}>${texto}</button>`;
  $('#pag-botones').innerHTML = paginas <= 1 ? '' : [
    boton(paginaBandeja - 1, '‹ Anterior', { deshabilitado: paginaBandeja === 1, etiqueta: 'Página anterior' }),
    ...numerosPagina(paginaBandeja, paginas).map((n) => (n === '…' ? '<span class="pag-puntos">…</span>' : boton(n, n, { actual: n === paginaBandeja, etiqueta: `Página ${n}` }))),
    boton(paginaBandeja + 1, 'Siguiente ›', { deshabilitado: paginaBandeja === paginas, etiqueta: 'Página siguiente' }),
  ].join('');
}

/** reiniciar: volver a la página 1 (filtros u orden nuevos). Con false se conserva la página. */
function pintarBandeja(reiniciar = true) {
  pintarOpcionesBandeja();
  const lista = ordenarBandeja(filtrarBandeja());
  estado.bandejaVisible = lista;
  const total = estado.bandeja.length;
  const valor = lista.reduce((s, p) => s + (p.precioBase || 0), 0);
  $('#fb-resumen').innerHTML = total
    ? `<b>${lista.length}</b> de ${total} cumplen los filtros${valor ? ` · ${esc(pesos(valor))} en total` : ''}`
    : '';
  $('#fb-descartar').disabled = !lista.length;
  $('#fb-descartar').textContent = lista.length ? `Descartar los ${lista.length} filtrados` : 'Descartar los filtrados';
  guardarFiltros();

  const paginas = Math.max(1, Math.ceil(lista.length / tamanoPagina()));
  if (reiniciar !== false) paginaBandeja = 1; // también cuando llega un evento (change)
  paginaBandeja = Math.min(Math.max(1, paginaBandeja), paginas);
  const pagina = lista.slice((paginaBandeja - 1) * tamanoPagina(), paginaBandeja * tamanoPagina());

  $('#lista-bandeja').innerHTML = pagina.length
    ? pagina.map((p) => tarjeta(p, { modo: 'bandeja' })).join('')
    : total
      ? '<div class="vacio">Ninguna oportunidad cumple estos filtros.<br><button class="btn peq" type="button" data-limpiar>Limpiar filtros</button></div>'
      : '<div class="vacio">No hay oportunidades nuevas sin revisar.<br>Use <b>Revisar SECOP ahora</b> o espere la alerta diaria.</div>';
  pintarPaginacion(lista.length);
}

$('#pag-botones').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pagina]');
  if (!b || b.disabled) return;
  paginaBandeja = Number(b.dataset.pagina);
  pintarBandeja(false);
  $('#lista-bandeja').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('#pag-tamano').addEventListener('change', () => pintarBandeja(true));

function limpiarFiltrosBandeja() {
  for (const id of CAMPOS_FILTRO) {
    const el = $(`#${id}`);
    if (id === 'orden-bandeja' || id === 'pag-tamano') continue;
    if (el.type === 'checkbox') el.checked = id === 'ocultar-cerrados';
    else el.value = '';
  }
  pintarBandeja();
}

restaurarFiltros();
let esperaTexto;
$('#filtros-bandeja').addEventListener('input', (e) => {
  if (e.target.type === 'search' || e.target.type === 'number') {
    clearTimeout(esperaTexto);
    esperaTexto = setTimeout(pintarBandeja, 200);
  }
});
$('#filtros-bandeja').addEventListener('change', (e) => {
  if (e.target.id === 'fb-depto') $('#fb-ciudad').value = '';
  pintarBandeja();
});
$('#orden-bandeja').addEventListener('change', pintarBandeja);
$('#fb-limpiar').addEventListener('click', limpiarFiltrosBandeja);

$('#fb-descartar').addEventListener('click', async () => {
  const ids = (estado.bandejaVisible || []).map((p) => p.id);
  if (!ids.length) return;
  if (!confirm(`¿Marcar como descartadas las ${ids.length} oportunidades que cumplen los filtros (todas las páginas)?\n\nSalen de la Bandeja; se pueden recuperar desde Seguimiento → Descartado.`)) return;
  const b = $('#fb-descartar');
  b.disabled = true;
  try {
    const r = await api('/api/procesos/lote', { method: 'POST', body: { ids, estadoInterno: 'descartado' } });
    const hechos = new Set(r.actualizados);
    estado.bandeja = estado.bandeja.filter((p) => !hechos.has(p.id));
    pintarBandeja();
    toast(`${hechos.size} descartadas${r.errores ? ` · ${r.errores} no se pudieron cambiar` : ''}`, Boolean(r.errores));
    await cargarInfo();
    pintarKpis();
  } catch (err) {
    toast(err.message, true);
  } finally {
    b.disabled = false;
  }
});

$('#lista-bandeja').addEventListener('click', async (e) => {
  if (e.target.closest('[data-limpiar]')) { limpiarFiltrosBandeja(); return; }
  const b = e.target.closest('button[data-acc]');
  if (!b) return;
  const id = b.closest('.tarjeta').dataset.id;
  b.disabled = true;
  try {
    await api(`/api/procesos/${encodeURIComponent(id)}`, { method: 'PATCH', body: { estadoInterno: b.dataset.acc } });
    estado.bandeja = estado.bandeja.filter((p) => p.id !== id);
    pintarBandeja(false);
    toast(`Marcado como ${ETIQUETA_ESTADO[b.dataset.acc].toLowerCase()}`);
    await cargarInfo();
    estado.seguimiento = await api('/api/procesos');
    pintarKpis();
  } catch (err) {
    b.disabled = false;
    toast(err.message, true);
  }
});

// ---------- revisar ahora ----------
$('#btn-ejecutar').addEventListener('click', async () => {
  const b = $('#btn-ejecutar');
  b.disabled = true;
  b.textContent = 'Revisando SECOP…';
  try {
    const r = await api('/api/alertas/ejecutar', { method: 'POST', body: { enviar: true } });
    toast(`${r.nuevos} oportunidades nuevas de ${r.encontrados} relevantes${r.descartadosPorAvance ? ` · ${r.descartadosPorAvance} omitidas por ya estar adjudicadas o en evaluación` : ''}${r.archivados ? ` · ${r.archivados} de la Bandeja archivadas como vencidas` : ''}${r.enviado ? ` · enviado por ${r.enviado}` : ''}${r.error ? ` · ${r.error}` : ''}`, Boolean(r.error));
    await cargarInfo();
    activarTab('bandeja');
  } catch (e) {
    toast(e.message, true);
  } finally {
    b.disabled = false;
    b.textContent = 'Revisar SECOP ahora';
  }
});

// ---------- BUSCAR ----------
function pintarFiltrosBusqueda() {
  const a = estado.ajustes;
  $('#b-perfiles').innerHTML = a.perfiles.filter((p) => p.activo).map((p) => `
    <label><input type="checkbox" value="${esc(p.id)}" checked> ${esc(p.nombre)}</label>`).join('');
  $('#b-depto').innerHTML = '<option value="">Todo el país</option>'
    + DEPARTAMENTOS.map((d) => `<option>${esc(d)}</option>`).join('');
  $('#b-modalidad').innerHTML = '<option value="">Las de la configuración</option>'
    + estado.info.modalidades.map((m) => `<option>${esc(m)}</option>`).join('');
}

$('#form-buscar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boton = e.submitter;
  const cuerpo = {
    texto: $('#b-texto').value,
    dias: Number($('#b-dias').value),
    valorMin: Number($('#b-valor-min').value) || undefined,
    valorMax: Number($('#b-valor-max').value) || undefined,
    departamentos: $('#b-depto').value ? [$('#b-depto').value] : undefined,
    modalidades: $('#b-modalidad').value ? [$('#b-modalidad').value] : undefined,
    perfilesIds: $$('#b-perfiles input:checked').map((i) => i.value),
    soloAbiertos: $('#b-abiertos').checked,
    incluirExcluidos: $('#b-excluidos').checked,
  };
  if (!cuerpo.texto.trim() && !cuerpo.perfilesIds.length) { toast('Elija al menos un perfil o escriba una búsqueda', true); return; }
  boton.disabled = true;
  $('#estado-buscar').textContent = 'Consultando datos abiertos de SECOP II… (puede tardar unos segundos)';
  $('#lista-buscar').innerHTML = '';
  try {
    const t0 = performance.now();
    const r = await api('/api/buscar', { method: 'POST', body: cuerpo });
    estado.busqueda = r.resultados;
    $('#estado-buscar').innerHTML = `<b>${r.resultados.length}</b> procesos relevantes (de ${r.consultados} revisados) en ${((performance.now() - t0) / 1000).toFixed(1)} s.`
      + (r.descartadosPorAvance ? ` Se ocultaron <b>${r.descartadosPorAvance}</b> que SECOP aún muestra como publicados pero ya tienen adjudicación, evaluación o cancelación (desmarque "Solo procesos abiertos" para verlos).` : '')
      + (r.avisoAvance ? ` <b>${esc(r.avisoAvance)}</b>` : '')
      + (r.truncado ? ' <b>Hay más resultados de los que se muestran:</b> reduzca el rango de días o agregue filtros.' : '');
    $('#lista-buscar').innerHTML = r.resultados.length
      ? r.resultados.slice(0, 300).map((p) => tarjeta(p, { modo: 'buscar' })).join('')
      : '<div class="vacio">Sin resultados con esos filtros.</div>';
  } catch (err) {
    $('#estado-buscar').textContent = '';
    toast(err.message, true);
  } finally {
    boton.disabled = false;
  }
});

$('#lista-buscar').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-acc="seguir"]');
  if (!b) return;
  const id = b.closest('.tarjeta').dataset.id;
  const p = estado.busqueda.find((x) => x.id === id);
  b.disabled = true;
  try {
    await api('/api/procesos', { method: 'POST', body: { ...p, estadoInterno: 'interesante' } });
    b.textContent = 'En seguimiento ✓';
    cargarInfo();
  } catch (err) {
    b.disabled = false;
    toast(err.message, true);
  }
});

// ---------- SEGUIMIENTO ----------
function pintarFiltroSeg() {
  $('#filtro-seg').innerHTML = '<option value="">En seguimiento (todos)</option>'
    + estado.info.estados.map((s) => `<option value="${s}">${ETIQUETA_ESTADO[s]}</option>`).join('');
}

/** Último cambio de estado (el historial completo queda en el título al pasar el mouse). */
function ultimoCambio(p) {
  const h = p.historial || [];
  if (!h.length) return '';
  const linea = (c) => `${fmtFecha(new Date(c.fecha))}: ${c.de ? `${ETIQUETA_ESTADO[c.de] || c.de} → ` : ''}${ETIQUETA_ESTADO[c.a] || c.a} (${c.por}${c.motivo ? `: ${c.motivo}` : ""})`;
  const u = h[h.length - 1];
  return `<div class="historial" title="${esc(h.map(linea).join('\n'))}">${esc(linea(u))}${h.length > 1 ? ` · ${h.length} cambios` : ''}</div>`;
}

async function cargarSeguimiento() {
  const tb = $('#tabla-seg tbody');
  tb.innerHTML = '<tr><td colspan="6" class="cargando">Cargando…</td></tr>';
  try {
    const f = $('#filtro-seg').value;
    let lista = await api(`/api/procesos${f ? `?estado=${f}` : ''}`);
    if (!f) lista = lista.filter((p) => p.estadoInterno !== 'nuevo');
    lista.sort((a, b) => cierreMs(a) - cierreMs(b));
    tb.innerHTML = lista.length ? lista.map((p) => `
      <tr data-id="${esc(p.id)}">
        <td><a href="${esc(enlaceSecop(p))}" target="_blank" rel="noopener">${esc(p.nombre.slice(0, 140))}</a>
          <div class="ayuda" style="margin:.2rem 0 0">${esc(p.entidad)}</div>
          ${avanceHtml(p.avance)}
          ${ultimoCambio(p)}</td>
        <td>${esc(p.modalidad)}<br><b>${esc(pesos(p.precioBase))}</b></td>
        <td>${cierreHtml(p.cierre)}</td>
        <td><select data-campo="estadoInterno">${estado.info.estados.map((s) => `<option value="${s}" ${s === p.estadoInterno ? 'selected' : ''}>${ETIQUETA_ESTADO[s]}</option>`).join('')}</select></td>
        <td><input data-campo="responsable" value="${esc(p.responsable)}" placeholder="¿Quién?"></td>
        <td><textarea data-campo="notas" rows="2" placeholder="Requisitos, RUP, contacto…">${esc(p.notas)}</textarea></td>
      </tr>`).join('')
      : '<tr><td colspan="6"><div class="vacio">Nada en seguimiento todavía. Marque procesos como interesantes desde la Bandeja o Buscar.</div></td></tr>';
  } catch (e) {
    tb.innerHTML = `<tr><td colspan="6">${esc(e.message)}</td></tr>`;
  }
}
$('#filtro-seg').addEventListener('change', cargarSeguimiento);

$('#tabla-seg').addEventListener('change', async (e) => {
  const campo = e.target.dataset.campo;
  if (!campo) return;
  const id = e.target.closest('tr').dataset.id;
  try {
    await api(`/api/procesos/${encodeURIComponent(id)}`, { method: 'PATCH', body: { [campo]: e.target.value } });
    toast('Guardado');
    cargarInfo();
  } catch (err) {
    toast(err.message, true);
  }
});

// ---------- PANORAMA ----------
const tooltip = $('#tooltip');
function mostrarTooltip(e, html) {
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const x = Math.min(e.clientX + 14, window.innerWidth - tooltip.offsetWidth - 8);
  tooltip.style.left = `${x}px`;
  tooltip.style.top = `${e.clientY + 14}px`;
}

function graficoBarras(titulo, filas, etiqueta, total, encabezado) {
  if (!filas.length) return `<div class="panel"><h2>${esc(titulo)}</h2><p class="ayuda">Sin datos en este periodo.</p></div>`;
  const max = Math.max(...filas.map((f) => f.n), 1);
  const pct = (n) => (total ? ((n / total) * 100).toFixed(1) : '0.0');
  return `
  <div class="panel">
    <h2>${esc(titulo)}</h2>
    <div class="barras" style="margin-top:.75rem">
      ${filas.map((f) => `
        <div class="barra-fila" data-tip="${esc(`<b>${esc(f[etiqueta])}</b><br>${f.n.toLocaleString('es-CO')} procesos (${pct(f.n)} %)${f.valor ? `<br>Valor base sumado: ${pesos(f.valor)}` : ''}`)}">
          <span class="nom">${esc(f[etiqueta])}</span>
          <span class="pista"><span class="relleno" style="width:${(f.n / max) * 82}%"></span><span class="val">${f.n.toLocaleString('es-CO')}</span></span>
        </div>`).join('')}
    </div>
    <details class="ver-tabla"><summary>Ver como tabla</summary>
      <table class="tabla" style="margin-top:.5rem">
        <thead><tr><th>${esc(encabezado)}</th><th class="num">Procesos</th><th class="num">%</th>${filas[0]?.valor !== undefined ? '<th class="num">Valor base</th>' : ''}</tr></thead>
        <tbody>${filas.map((f) => `<tr><td>${esc(f[etiqueta])}</td><td class="num">${f.n.toLocaleString('es-CO')}</td><td class="num">${pct(f.n)}</td>${f.valor !== undefined ? `<td class="num">${f.valor === null ? '—' : esc(pesos(f.valor))}</td>` : ''}</tr>`).join('')}</tbody>
      </table>
    </details>
  </div>`;
}

$('#form-panorama').addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = $('#panorama-res');
  res.innerHTML = '<div class="cargando">Consultando…</div>';
  try {
    const r = await api('/api/panorama', {
      method: 'POST',
      body: {
        palabras: $('#p-palabras').value.split(','),
        desde: $('#p-desde').value,
        hasta: $('#p-hasta').value,
        soloAbiertos: $('#p-abiertos').checked,
      },
    });
    if (!r.total) { res.innerHTML = '<div class="vacio">No hay procesos con esas palabras en ese rango.</div>'; return; }
    const de = (m) => r.porModalidad.filter((x) => x.modalidad.startsWith(m)).reduce((s, x) => s + x.n, 0);
    const kpi = (v, l) => `<div class="kpi"><div class="v">${v.toLocaleString('es-CO')}</div><div class="l">${l}</div></div>`;
    res.innerHTML = `
      <div class="kpis">
        ${kpi(r.total, 'Procesos en total')}
        ${kpi(de('Mínima cuantía'), 'Mínima cuantía')}
        ${kpi(de('Contratación régimen especial'), 'Régimen especial')}
        ${kpi(de('Solicitud de información'), 'Sondeos de precios')}
      </div>
      <div class="graficos">
        ${graficoBarras('Procesos por modalidad', r.porModalidad, 'modalidad', r.total, 'Modalidad')}
        ${graficoBarras('Departamentos con más procesos', r.porDepartamento, 'departamento', r.total, 'Departamento')}
      </div>
      <p class="ayuda">Cuenta los procesos cuyo nombre contiene alguna de las palabras. Fuente: SECOP II, datos abiertos (datos.gov.co).</p>`;
  } catch (err) {
    res.innerHTML = '';
    toast(err.message, true);
  }
});

for (const id of ['#panorama-res', '#metricas-res']) {
  $(id).addEventListener('mousemove', (e) => {
    const f = e.target.closest('[data-tip]');
    if (f) mostrarTooltip(e, f.dataset.tip); else tooltip.hidden = true;
  });
  $(id).addEventListener('mouseleave', () => { tooltip.hidden = true; });
}

// ---------- MÉTRICAS ----------
/** Columnas por día (una sola serie). */
function graficoDiario(titulo, serie, campo, unidad) {
  const max = Math.max(...serie.map((f) => f[campo]), 0);
  const total = serie.reduce((s, f) => s + f[campo], 0);
  const dia = (d) => new Date(`${d}T12:00:00-05:00`).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short' });
  return `
  <div class="panel">
    <div class="barra"><h2>${esc(titulo)}</h2><span class="ayuda" style="margin:0">${total.toLocaleString('es-CO')} en el periodo${max ? ` · máx. ${max.toLocaleString('es-CO')} en un día` : ''}</span></div>
    <div class="columnas">
      ${serie.map((f) => `
        <div class="col" data-tip="${esc(`<b>${dia(f.dia)}</b><br>${f[campo].toLocaleString('es-CO')} ${unidad}${f.ejecuciones ? `<br>${f.ejecuciones} revisión(es)${f.errores ? `, ${f.errores} con avisos` : ''}` : '<br>Sin revisiones'}`)}">
          ${f[campo] ? `<span class="relleno-v" style="height:${(f[campo] / max) * 100}%"></span>` : ''}
        </div>`).join('')}
    </div>
    <div class="eje-x"><span>${esc(dia(serie[0].dia))}</span><span>${esc(dia(serie[serie.length - 1].dia))}</span></div>
    <details class="ver-tabla"><summary>Ver como tabla</summary>
      <table class="tabla" style="margin-top:.5rem">
        <thead><tr><th>Día</th><th class="num">${esc(unidad)}</th><th class="num">Revisiones</th></tr></thead>
        <tbody>${serie.filter((f) => f.ejecuciones || f[campo]).map((f) => `<tr><td>${esc(dia(f.dia))}</td><td class="num">${f[campo]}</td><td class="num">${f.ejecuciones}</td></tr>`).join('') || '<tr><td colspan="3" class="ayuda">Sin datos.</td></tr>'}</tbody>
      </table>
    </details>
  </div>`;
}

async function cargarMetricas() {
  const res = $('#metricas-res');
  res.innerHTML = '<div class="cargando">Calculando…</div>';
  try {
    const m = await api(`/api/metricas?dias=${$('#m-dias').value}`);
    const t = m.totales;
    const kpi = (v, l) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`;
    const embudo = m.embudo.map((f) => ({ estado: ETIQUETA_ESTADO[f.estado] || f.estado, n: f.n, valor: f.valor }));
    const totalEmbudo = embudo.reduce((s, f) => s + f.n, 0);
    res.innerHTML = `
      <div class="kpis">
        ${kpi(t.nuevos.toLocaleString('es-CO'), 'Oportunidades nuevas detectadas')}
        ${kpi(t.valorNuevos ? pesos(t.valorNuevos) : '—', 'Valor base de esas oportunidades')}
        ${kpi(t.mensajes.toLocaleString('es-CO'), 'Mensajes de WhatsApp enviados')}
        ${kpi(t.tasaExito === null ? '—' : `${Math.round(t.tasaExito * 100)} %`, 'Ganados sobre cerrados (ganados + perdidos)')}
        ${kpi(`${t.ejecuciones}${t.ejecucionesConError ? ` <small>(${t.ejecucionesConError} con avisos)</small>` : ''}`, 'Revisiones de SECOP')}
      </div>
      ${graficoDiario('Oportunidades nuevas por día', m.serie, 'nuevos', 'oportunidades nuevas')}
      <div class="graficos">
        ${graficoBarras('Embudo comercial (todos los procesos guardados)', embudo, 'estado', totalEmbudo, 'Estado')}
        ${graficoBarras('Nuevas por perfil', m.porPerfil, 'nombre', t.nuevos, 'Perfil')}
        ${graficoBarras('Nuevas por modalidad', m.porModalidad, 'nombre', t.nuevos, 'Modalidad')}
        ${graficoDiario('Mensajes de WhatsApp por día', m.serie, 'mensajes', 'mensajes')}
      </div>
      <p class="ayuda">Una oportunidad puede encajar en varios perfiles, así que la suma por perfil puede ser mayor que el total. El valor del embudo es la suma del precio base de SECOP.</p>`;
  } catch (err) {
    res.innerHTML = `<div class="vacio">${esc(err.message)}</div>`;
  }
}
$('#m-dias').addEventListener('change', cargarMetricas);

// ---------- CONFIGURACIÓN ----------
const lineas = (txt) => txt.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

function editorPerfil(p) {
  return `
  <div class="perfil-ed" data-id="${esc(p.id)}">
    <div class="campo"><label>Nombre</label><input data-f="nombre" value="${esc(p.nombre)}"></div>
    <div class="campo"><label>Peso</label><input data-f="peso" type="number" min="1" max="10" value="${p.peso}"></div>
    <label class="check"><input data-f="activo" type="checkbox" ${p.activo ? 'checked' : ''}> Activo</label>
    <button type="button" class="btn peq peligro" data-acc="quitar">Quitar</button>
    <div class="campo palabras"><label>Palabras clave (una por línea o separadas por comas)</label>
      <textarea data-f="palabras" rows="3">${esc(p.palabras.join(', '))}</textarea></div>
  </div>`;
}

function pintarConfig() {
  const a = estado.ajustes;
  const al = a.alerta;
  $('#c-activa').checked = al.activa;
  $('#c-hora').value = al.hora;
  $('#c-dias').innerHTML = DIAS_SEMANA.map((d, i) => `<label><input type="checkbox" value="${i}" ${al.dias.includes(i) ? 'checked' : ''}> ${d}</label>`).join('');
  $('#c-dias-atras').value = al.diasAtras;
  $('#c-puntaje').value = al.puntajeMinimo;
  $('#c-valor').value = al.valorMinimo || 0;
  $('#c-telefonos').value = (al.telefonos || []).join(', ');
  $(`input[name="c-canal"][value="${al.canal === 'web' ? 'web' : 'meta'}"]`).checked = true;
  $('#c-plantilla').value = al.plantilla || '';
  $('#c-idioma').value = al.idioma || 'es';
  $('#c-max').value = al.maxMensajes || 10;
  $('#c-max-web').value = al.maxProcesosWeb || 15;
  estado.gruposMarcados = new Map((al.grupos || []).map((g) => [g.id, g.nombre]));
  pintarGrupos();
  $('#c-cierres').checked = al.avisarCierres;
  $('#c-hora-activa').checked = Boolean(al.cadaHoraActiva);
  $('#c-hora-puntaje').value = al.cadaHoraPuntaje ?? 15;
  $('#c-hora-desde').value = al.cadaHoraDesde ?? 7;
  $('#c-hora-hasta').value = al.cadaHoraHasta ?? 19;
  $('#perfiles').innerHTML = a.perfiles.map(editorPerfil).join('');
  $('#c-exclusiones').value = a.exclusiones.join(', ');
  $('#c-modalidades').innerHTML = estado.info.modalidades.map((m) => `<label><input type="checkbox" value="${esc(m)}" ${a.modalidades.includes(m) ? 'checked' : ''}> ${esc(m)}</label>`).join('');
  $('#c-deptos').innerHTML = DEPARTAMENTOS.map((d) => `<label><input type="checkbox" value="${esc(d)}" ${a.departamentos.includes(d) ? 'checked' : ''}> ${esc(d)}</label>`).join('');

  mostrarCanal();
  refrescarWeb();
}

// ---------- WhatsApp: canal, vinculación (WhatsApp Web) y grupos ----------
const canalElegido = () => $('input[name="c-canal"]:checked')?.value || 'meta';

function mostrarCanal() {
  const canal = canalElegido();
  $$('[data-canal]').forEach((el) => { el.hidden = el.dataset.canal !== canal; });
  const wa = estado.info.whatsapp || {};
  let aviso = '';
  if (canal === 'meta' && !wa.meta) {
    aviso = 'La API oficial no está configurada en este servidor (<code>WHATSAPP_PHONE_NUMBER_ID</code> y <code>WHATSAPP_ACCESS_TOKEN</code>). Mientras tanto, la alerta solo guarda lo nuevo en la Bandeja.';
  } else if (canal === 'web' && !wa.web?.habilitado) {
    aviso = 'WhatsApp Web está deshabilitado en este servidor (<code>WHATSAPP_WEB_ENABLED=true</code> solo en producción). Vincule el número desde la app de producción.';
  }
  $('#aviso-wa').innerHTML = aviso;
  $('#aviso-wa').classList.toggle('oculto', !aviso);
}
$$('input[name="c-canal"]').forEach((r) => r.addEventListener('change', mostrarCanal));

const ETIQUETA_WEB = { DESCONECTADO: 'Sin vincular', CONECTANDO: 'Conectando…', QR: 'Esperando vinculación', CONECTADO: 'Conectado' };
let sondeoWeb = null;

function pintarWeb(s) {
  estado.web = s;
  const conectado = s.estado === 'CONECTADO';
  $('#wa-estado').innerHTML = `<span class="wa-punto ${conectado ? 'ok' : s.estado === 'DESCONECTADO' ? '' : 'espera'}"></span> ${esc(ETIQUETA_WEB[s.estado] || s.estado)}${conectado && s.telefono ? ` · +${esc(s.telefono)}${s.nombre ? ` (${esc(s.nombre)})` : ''}` : ''}`;
  $('#wa-error').textContent = s.error || '';
  $('#wa-vinculo').innerHTML = s.qr
    ? `<img src="${esc(s.qr)}" alt="Código QR para vincular WhatsApp" width="220" height="220">`
    : s.codigo
      ? `<div class="wa-codigo">${esc(s.codigo.replace(/(.{4})(.{4})/, '$1-$2'))}</div><p class="ayuda" style="margin:0">Dispositivos vinculados → Vincular con el número de teléfono</p>`
      : '';
  for (const id of ['#wa-qr', '#wa-codigo', '#wa-tel']) $(id).disabled = !s.habilitado || conectado;
  $('#wa-desconectar').disabled = !s.habilitado || s.estado === 'DESCONECTADO';
  $('#wa-grupos-cargar').disabled = !conectado;

  // Mientras espera el QR o la conexión, consulta el estado cada 3 s (solo con la pestaña abierta).
  clearTimeout(sondeoWeb);
  if (['QR', 'CONECTANDO'].includes(s.estado) && $('#tab-config').classList.contains('activa')) {
    sondeoWeb = setTimeout(refrescarWeb, 3000);
  }
}

async function refrescarWeb() {
  try {
    pintarWeb(await api('/api/whatsapp/web'));
  } catch (err) {
    $('#wa-error').textContent = err.message;
  }
}

async function accionWeb(boton, ruta, cuerpo) {
  boton.disabled = true;
  try {
    pintarWeb(await api(ruta, { method: 'POST', body: cuerpo }));
  } catch (err) {
    toast(err.message, true);
    boton.disabled = false;
  }
}
$('#wa-qr').addEventListener('click', (e) => accionWeb(e.target, '/api/whatsapp/web/conectar', {}));
$('#wa-codigo').addEventListener('click', (e) => {
  const telefono = $('#wa-tel').value.trim();
  if (!telefono) { toast('Escriba el número que va a vincular', true); return; }
  accionWeb(e.target, '/api/whatsapp/web/conectar', { telefono });
});
$('#wa-desconectar').addEventListener('click', (e) => {
  if (confirm('¿Desvincular el número de WhatsApp Web? Habrá que volver a escanear el QR.')) accionWeb(e.target, '/api/whatsapp/web/desconectar');
});

function pintarGrupos() {
  const marcados = estado.gruposMarcados || new Map();
  // Los ya elegidos se muestran aunque no se hayan cargado los grupos del número.
  const lista = new Map([...marcados].map(([id, nombre]) => [id, { id, nombre, miembros: null }]));
  for (const g of estado.gruposWeb || []) lista.set(g.id, g);
  $('#c-grupos').innerHTML = lista.size
    ? [...lista.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')).map((g) => `
      <label><input type="checkbox" value="${esc(g.id)}" data-nombre="${esc(g.nombre)}" ${marcados.has(g.id) ? 'checked' : ''}> ${esc(g.nombre)}${g.miembros ? ` <small>(${g.miembros})</small>` : ''}</label>`).join('')
    : '<span class="ayuda" style="margin:0">Vincule el número y pulse "Cargar grupos del número". Solo aparecen los grupos de los que ese número es miembro.</span>';
}
$('#c-grupos').addEventListener('change', (e) => {
  const i = e.target;
  if (i.checked) estado.gruposMarcados.set(i.value, i.dataset.nombre);
  else estado.gruposMarcados.delete(i.value);
});
$('#wa-grupos-cargar').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    estado.gruposWeb = await api('/api/whatsapp/web/grupos');
    pintarGrupos();
    toast(`${estado.gruposWeb.length} grupos encontrados`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    e.target.disabled = false;
  }
});

$('#btn-add-perfil').addEventListener('click', () => {
  $('#perfiles').insertAdjacentHTML('beforeend', editorPerfil({ id: `p${Date.now()}`, nombre: 'Nuevo perfil', peso: 3, activo: true, palabras: [] }));
});
$('#perfiles').addEventListener('click', (e) => {
  if (e.target.dataset.acc === 'quitar' && confirm('¿Quitar este perfil?')) e.target.closest('.perfil-ed').remove();
});

const horaValida = (v, porDefecto) => {
  const n = Number(v);
  return v !== '' && Number.isInteger(n) && n >= 0 && n <= 23 ? n : porDefecto;
};

function leerConfig() {
  return {
    alerta: {
      activa: $('#c-activa').checked,
      hora: $('#c-hora').value || '07:00',
      dias: $$('#c-dias input:checked').map((i) => Number(i.value)),
      diasAtras: Number($('#c-dias-atras').value) || 5,
      puntajeMinimo: Number($('#c-puntaje').value) || 1,
      valorMinimo: Number($('#c-valor').value) || 0,
      canal: canalElegido(),
      telefonos: lineas($('#c-telefonos').value),
      grupos: [...(estado.gruposMarcados || new Map())].map(([id, nombre]) => ({ id, nombre })),
      plantilla: $('#c-plantilla').value.trim(),
      idioma: $('#c-idioma').value.trim() || 'es',
      maxMensajes: Number($('#c-max').value) || 10,
      maxProcesosWeb: Number($('#c-max-web').value) || 15,
      avisarCierres: $('#c-cierres').checked,
      cadaHoraActiva: $('#c-hora-activa').checked,
      cadaHoraPuntaje: Number($('#c-hora-puntaje').value) || 15,
      cadaHoraDesde: horaValida($('#c-hora-desde').value, 7),
      cadaHoraHasta: horaValida($('#c-hora-hasta').value, 19),
    },
    perfiles: $$('#perfiles .perfil-ed').map((el) => ({
      id: el.dataset.id,
      nombre: $('[data-f="nombre"]', el).value.trim() || 'Sin nombre',
      peso: Number($('[data-f="peso"]', el).value) || 1,
      activo: $('[data-f="activo"]', el).checked,
      palabras: lineas($('[data-f="palabras"]', el).value),
    })),
    exclusiones: lineas($('#c-exclusiones').value),
    modalidades: $$('#c-modalidades input:checked').map((i) => i.value),
    departamentos: $$('#c-deptos input:checked').map((i) => i.value),
  };
}

$('#form-config').addEventListener('submit', async (e) => {
  e.preventDefault();
  const datos = leerConfig();
  if (!datos.modalidades.length) { toast('Marque al menos una modalidad', true); return; }
  try {
    estado.ajustes = await api('/api/ajustes', { method: 'PUT', body: datos });
    pintarFiltrosBusqueda();
    toast('Configuración guardada');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#btn-restaurar').addEventListener('click', async () => {
  if (!confirm('¿Volver a los perfiles, exclusiones y alerta iniciales? Se pierden los cambios.')) return;
  estado.ajustes = await api('/api/ajustes/restaurar', { method: 'POST' });
  pintarConfig();
  pintarFiltrosBusqueda();
  toast('Valores iniciales restaurados');
});

$('#btn-probar').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    // Guarda primero para probar con lo que está en pantalla.
    estado.ajustes = await api('/api/ajustes', { method: 'PUT', body: leerConfig() });
    const r = await api('/api/alertas/probar', { method: 'POST' });
    toast(`Prueba enviada: ${r.enviado.join(' y ')}`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    e.target.disabled = false;
  }
});

async function cargarEjecuciones() {
  const filas = await api('/api/alertas/ejecuciones');
  $('#tabla-ejec tbody').innerHTML = filas.length ? filas.map((f) => `
    <tr>
      <td>${esc(fmtFecha(new Date(f.inicio)))}</td>
      <td>${esc(f.origen)}${f.por && f.por !== 'sistema' ? `<div class="ayuda" style="margin:0">${esc(f.por)}</div>` : ''}</td>
      <td class="num">${f.encontrados}</td>
      <td class="num">${f.nuevos}</td>
      <td>${esc(f.enviado || '—')}</td>
      <td>${esc(f.error || (f.fin ? '' : 'en curso…'))}</td>
    </tr>`).join('') : '<tr><td colspan="6" class="ayuda">Aún no hay ejecuciones.</td></tr>';
}

// ---------- sesión ----------
const mostrar = (vista) => {
  $('#vista-cargando').hidden = true;
  $('#vista-login').hidden = vista !== 'login';
  $('#vista-app').hidden = vista !== 'app';
};

/** Mensaje en español según el código de error de Firebase Auth. */
function mensajeErrorLogin(err) {
  const codigo = err?.code || '';
  if (/invalid-credential|wrong-password|user-not-found|invalid-login-credentials|invalid-email/.test(codigo)) return 'Correo o contraseña incorrectos.';
  if (codigo.includes('too-many-requests')) return 'Demasiados intentos seguidos: Firebase bloqueó el acceso un rato. Espere unos minutos o use "Olvidé mi contraseña".';
  if (codigo.includes('user-disabled')) return 'Este usuario está deshabilitado en Firebase.';
  if (codigo.includes('network-request-failed')) return 'No hay conexión con Firebase. Revise la red.';
  if (/api-key|referer|unauthorized-domain|app-not-authorized/.test(codigo)) return `La configuración de Firebase del frontend no sirve para este dominio (${codigo}). Revise las variables VITE_FIREBASE_*.`;
  return `No se pudo iniciar sesión (${codigo || err?.message || 'error desconocido'}).`;
}

const avisoLogin = (texto) => { $('#login-error').textContent = texto; };

$('#form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const b = $('#form-login button[type="submit"]');
  b.disabled = true;
  avisoLogin('Verificando…');
  try {
    await signInWithEmailAndPassword(auth, $('#login-email').value.trim(), $('#login-clave').value);
    // onAuthStateChanged continúa con la carga de la app.
  } catch (err) {
    console.error('[login]', err);
    avisoLogin(mensajeErrorLogin(err));
    b.disabled = false;
  }
});

$('#btn-olvide').addEventListener('click', async () => {
  const email = $('#login-email').value.trim();
  if (!email) { $('#login-error').textContent = 'Escriba su correo y vuelva a pulsar "Olvidé mi contraseña".'; return; }
  try {
    await sendPasswordResetEmail(auth, email);
    $('#login-error').textContent = 'Le enviamos un correo para cambiar la contraseña.';
  } catch {
    $('#login-error').textContent = 'No se pudo enviar el correo. Revise la dirección.';
  }
});

$('#btn-salir').addEventListener('click', () => signOut(auth));

async function iniciar() {
  avisoLogin('Sesión iniciada. Cargando el radar…');
  try {
    [estado.ajustes] = await Promise.all([api('/api/ajustes'), cargarInfo()]);
  } catch (e) {
    console.error('[iniciar]', e);
    const motivo = e.status === 403 || e.status === 401
      ? e.message // sin permiso o sesión rechazada por la API
      : `No se pudo conectar con la API (${import.meta.env.VITE_API_URL || 'http://localhost:3100'}): ${e.message}`;
    await signOut(auth).catch(() => {});
    mostrar('login');
    avisoLogin(motivo);
    $('#form-login button[type="submit"]').disabled = false;
    return;
  }
  avisoLogin('');
  mostrar('app');
  $('#usuario').textContent = estado.info.usuario?.email || '';
  pintarFiltrosBusqueda();
  pintarFiltroSeg();
  // Panorama: por defecto, el mes en curso.
  const hoy = new Date();
  $('#p-desde').value = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toLocaleDateString('en-CA');
  $('#p-hasta').value = hoy.toLocaleDateString('en-CA');
  cargarFrescura();
  const inicial = location.hash.slice(1);
  activarTab(TABS.includes(inicial) ? inicial : 'bandeja');
}

onAuthStateChanged(auth, (usuario) => {
  if (usuario) {
    iniciar().catch((e) => {
      console.error('[iniciar]', e);
      mostrar('login');
      avisoLogin(`Error al cargar la app: ${e.message}`);
    });
  } else {
    mostrar('login');
  }
});
