// Radar SECOP · interfaz
import './styles.css';
import { onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { DEPARTAMENTOS, ETIQUETA_ESTADO, fechaCorta, fechaUtc, pesos } from '@secop/shared';
import { auth } from './firebase.js';
import { api } from './api.js';
import { enlaceSecopHtml, ficha } from './ficha.js';
import { mostrarTablero, VISTAS_TABLERO } from './tablero.js';
import {
  $, $$, activarTooltip, chipLinea, esc, estado, opcionesConConteo, plegar, toast,
} from './ui.js';

const DIAS_SEMANA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const fmtFecha = (d, conHora = true) => fechaCorta(d, { conHora });

// ---------- secciones (la dirección #… dice cuál: una vista del tablero, una ficha o una pestaña) ----------
const SECCIONES = {
  buscar: () => {},
  fuera: () => cargarFuera(),
  metricas: () => cargarMetricas(),
  panorama: () => { if (!$('#panorama-res').innerHTML.trim()) $('#form-panorama').requestSubmit(); },
  config: () => { pintarConfig(); cargarEjecuciones(); },
};
function navegar() {
  const ruta = location.hash.slice(1);
  const base = ruta.split('/')[0];
  const enTablero = base === 'proceso' || VISTAS_TABLERO.includes(base);
  const seccion = enTablero ? 'tablero' : base in SECCIONES ? base : null;
  if (!seccion) { location.replace('#hoy'); return; } // vuelve a entrar por hashchange
  $$('.pestanas button').forEach((b) => b.classList.toggle('activa', b.dataset.tab === seccion));
  $$('.tab').forEach((x) => x.classList.toggle('activa', x.id === `tab-${seccion}`));
  if (enTablero) mostrarTablero(ruta); else SECCIONES[seccion]();
}
$$('.pestanas button').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.tab === 'tablero' ? 'hoy' : b.dataset.tab; }));

async function cargarFrescura() {
  const el = $('#frescura');
  try {
    const d = fechaUtc((await api('/api/dataset')).ultimaPublicacion);
    const horas = (Date.now() - d) / 3.6e6;
    el.textContent = `Datos abiertos al ${fmtFecha(d)}`;
    el.classList.toggle('vieja', horas > 48);
    el.title = `Proceso más reciente en datos.gov.co (hace ${Math.round(horas)} h). Para procesos de hoy, revise también SECOP II directamente.`;
  } catch {
    el.textContent = 'Datos: sin conexión';
  }
}

// ---------- revisar ahora (corre en el servidor cerca de un minuto) ----------
$('#btn-ejecutar').addEventListener('click', async () => {
  const b = $('#btn-ejecutar');
  b.disabled = true;
  b.textContent = 'Revisando SECOP…';
  try {
    let r = await api('/api/consulta', { method: 'POST' });
    while (r.enCurso) {
      await new Promise((listo) => { setTimeout(listo, 3000); });
      r = await api('/api/consulta');
    }
    if (r.error) throw new Error(`La consulta falló: ${r.error}`);
    const c = r.resultado;
    toast(`${c.nuevos} nuevos · ${c.encontrados} abiertos en nuestras líneas, de ${c.consultados.toLocaleString('es-CO')} revisados${c.error ? ` · ${c.error}` : ''}`, Boolean(c.error));
    if (location.hash === '#hoy') navegar(); else location.hash = 'hoy';
    cargarFrescura();
  } catch (e) {
    toast(e.message, true);
  } finally {
    b.disabled = false;
    b.textContent = 'Revisar SECOP ahora';
  }
});

// ---------- BUSCAR ----------
function pintarFiltrosBusqueda() {
  $('#b-lineas').innerHTML = estado.ajustes.vigilancia.lineas.filter((p) => p.activo).map((p) => `
    <label><input type="checkbox" value="${esc(p.id)}" checked> ${esc(p.nombre)}</label>`).join('');
  $('#b-depto').innerHTML = '<option value="">Todo el país</option>'
    + DEPARTAMENTOS.map((d) => `<option>${esc(d)}</option>`).join('');
  $('#b-modalidad').innerHTML = '<option value="">Todas</option>'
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
    lineasIds: $$('#b-lineas input:checked').map((i) => i.value),
    soloAbiertos: $('#b-abiertos').checked,
    incluirFuera: $('#b-fuera').checked,
  };
  if (!cuerpo.texto.trim() && !cuerpo.lineasIds.length) { toast('Elija al menos una línea o escriba una búsqueda', true); return; }
  boton.disabled = true;
  $('#estado-buscar').textContent = 'Consultando datos abiertos de SECOP II… (puede tardar unos segundos)';
  $('#lista-buscar').innerHTML = '';
  try {
    const t0 = performance.now();
    const r = await api('/api/buscar', { method: 'POST', body: cuerpo });
    $('#estado-buscar').innerHTML = `<b>${r.resultados.length}</b> procesos (de ${r.consultados} revisados) en ${((performance.now() - t0) / 1000).toFixed(1)} s.`
      + (r.ocultos ? ` Se ocultaron <b>${r.ocultos}</b> que no pasan los filtros: sin fecha de cierre, ya cerrados, por debajo del valor mínimo o con una palabra de exclusión.` : '')
      + (r.truncado ? ' <b>Hay más resultados de los que se muestran:</b> reduzca el rango de días o agregue filtros.' : '');
    $('#lista-buscar').innerHTML = r.resultados.length
      ? r.resultados.slice(0, 300).map((p) => ficha(p, { modo: 'buscar' })).join('')
      : '<div class="vacio">Sin resultados con esos filtros.</div>';
  } catch (err) {
    $('#estado-buscar').textContent = '';
    toast(err.message, true);
  } finally {
    boton.disabled = false;
  }
});

activarTooltip($('#lista-buscar'));

/** Trae un proceso al tablero en estado Revisar. */
async function traer(boton, id) {
  boton.disabled = true;
  try {
    await api('/api/procesos', { method: 'POST', body: { id } });
    boton.textContent = 'En el tablero ✓';
    toast('Quedó en el tablero, en estado Revisar');
  } catch (err) {
    boton.disabled = false;
    toast(err.message, true);
  }
}
$('#lista-buscar').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-acc="traer"]');
  if (b) traer(b, b.closest('.ficha').dataset.id);
});

// ---------- FUERA DE FILTROS ----------
const MAX_FUERA = 300;
let fuera = [];
/** El motivo sin el detalle entre comillas, para agrupar. */
const tipoMotivo = (m) => m.replace(/ «.*$/, '');
async function cargarFuera() {
  const dia = $('#x-dia');
  if (!dia.value) dia.value = (await api('/api/dataset').catch(() => ({}))).ultimaPublicacion?.slice(0, 10) || new Date().toLocaleDateString('en-CA');
  $('#tabla-fuera tbody').innerHTML = '<tr><td colspan="6" class="cargando">Cargando…</td></tr>';
  try {
    fuera = await api(`/api/fuera?dia=${dia.value}`);
    pintarFuera();
  } catch (err) {
    $('#tabla-fuera tbody').innerHTML = `<tr><td colspan="6">${esc(err.message)}</td></tr>`;
  }
}
function pintarFuera() {
  const nombre = (id) => estado.ajustes.vigilancia.lineas.find((l) => l.id === id)?.nombre || id;
  opcionesConConteo($('#x-motivo'), fuera.length, fuera.map((p) => [tipoMotivo(p.motivo), tipoMotivo(p.motivo)]), 'Todos');
  opcionesConConteo($('#x-linea'), fuera.length, fuera.flatMap((p) => p.lineas.map((id) => [id, nombre(id)])), 'Todas');
  const [motivo, linea, texto] = [$('#x-motivo').value, $('#x-linea').value, plegar($('#x-texto').value.trim())];
  const lista = fuera.filter((p) => (!motivo || tipoMotivo(p.motivo) === motivo) && (!linea || p.lineas.includes(linea))
    && (!texto || plegar(`${p.nombre} ${p.entidad}`).includes(texto))).sort((a, b) => (b.valor || 0) - (a.valor || 0));
  $('#x-resumen').textContent = lista.length ? `${lista.length} de ${fuera.length}${lista.length > MAX_FUERA ? `. Se muestran los ${MAX_FUERA} de mayor valor.` : ''}` : '';
  $('#tabla-fuera tbody').innerHTML = lista.slice(0, MAX_FUERA).map((p) => `
    <tr data-id="${esc(p.id)}">
      <td><b>${esc(p.nombre)}</b><div class="ayuda" style="margin:.2rem 0 0">${esc(p.entidad)}${p.departamento ? ` · ${esc(p.departamento)}` : ''}</div></td>
      <td><div class="chips" style="margin:0">${p.lineas.map(chipLinea).join('')}</div></td>
      <td>${esc(p.modalidad)}<br><b>${esc(pesos(p.valor))}</b></td>
      <td>${p.cierre ? esc(fmtFecha(`${p.cierre}-05:00`)) : '—'}</td>
      <td>${esc(p.motivo)}</td>
      <td><div class="enlaces">${enlaceSecopHtml(p)}<button type="button" class="btn peq" data-acc="traer">Traer al tablero</button></div></td>
    </tr>`).join('') || '<tr><td colspan="6"><div class="vacio">No hay procesos guardados para ese día con estos filtros.</div></td></tr>';
}
$('#x-dia').addEventListener('change', cargarFuera);
for (const id of ['#x-motivo', '#x-linea']) $(id).addEventListener('change', pintarFuera);
$('#x-texto').addEventListener('input', pintarFuera);
$('#tabla-fuera').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-acc="traer"]');
  if (b) traer(b, b.closest('tr').dataset.id);
});

// ---------- PANORAMA ----------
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

for (const id of ['#panorama-res', '#metricas-res']) activarTooltip($(id));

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
        ${kpi(t.nuevos.toLocaleString('es-CO'), 'Procesos nuevos detectados')}
        ${kpi(t.valorNuevos ? pesos(t.valorNuevos) : '—', 'Valor base de esos procesos')}
        ${kpi(t.mensajes.toLocaleString('es-CO'), 'Correos y mensajes enviados')}
        ${kpi(t.tasaExito === null ? '—' : `${Math.round(t.tasaExito * 100)} %`, 'Ganados sobre cerrados (ganados + perdidos)')}
        ${kpi(`${t.ejecuciones}${t.ejecucionesConError ? ` <small>(${t.ejecucionesConError} con avisos)</small>` : ''}`, 'Consultas a SECOP')}
      </div>
      ${graficoDiario('Procesos nuevos por día', m.serie, 'nuevos', 'procesos nuevos')}
      <div class="graficos">
        ${graficoBarras('Embudo comercial (todos los procesos guardados)', embudo, 'estado', totalEmbudo, 'Estado')}
        ${graficoBarras('Nuevos por línea', m.porLinea, 'nombre', t.nuevos, 'Línea')}
        ${graficoBarras('Descartados por motivo', m.porMotivo, 'nombre', m.porMotivo.reduce((s, f) => s + f.n, 0), 'Motivo')}
        ${graficoBarras('Nuevos por modalidad', m.porModalidad, 'nombre', t.nuevos, 'Modalidad')}
        ${graficoDiario('Correos y mensajes por día', m.serie, 'mensajes', 'envíos')}
      </div>
      <p class="ayuda">Un proceso puede caer en varias líneas, así que la suma por línea puede ser mayor que el total. Los motivos de descarte muestran qué palabras o códigos conviene afinar. El valor del embudo es la suma del precio base de SECOP.</p>`;
  } catch (err) {
    res.innerHTML = `<div class="vacio">${esc(err.message)}</div>`;
  }
}
$('#m-dias').addEventListener('change', cargarMetricas);

// ---------- CONFIGURACIÓN ----------
const separar = (txt) => txt.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

function editorLinea(l) {
  const campo = (clave, titulo, valor, ejemplo) => `<div class="campo palabras"><label>${titulo}<textarea data-f="${clave}" rows="2" placeholder="${ejemplo}">${esc(valor.join(', '))}</textarea></label></div>`;
  return `
  <div class="linea-ed" data-id="${esc(l.id)}">
    <input data-f="color" type="color" value="${esc(l.color)}" aria-label="Color de la etiqueta">
    <div class="campo"><label>Nombre<input data-f="nombre" value="${esc(l.nombre)}"></label></div>
    <div class="campo"><label>Peso (0 a 10)<input data-f="peso" type="number" min="0" max="10" step="1" value="${l.peso}"></label></div>
    <label class="check"><input data-f="activo" type="checkbox" ${l.activo ? 'checked' : ''}> Activa</label>
    <button type="button" class="btn peq peligro" data-acc="quitar">Quitar</button>
    ${campo('palabras', 'Palabras clave', l.palabras, 'separadas por comas')}
    ${campo('codigos', 'Códigos UNSPSC', l.codigos, '85101500, 85101600')}
    ${campo('exclusiones', 'Excluir si dice', l.exclusiones, 'separadas por comas')}
  </div>`;
}

// Campo del formulario → ruta en la configuración de vigilancia
const NUMEROS = {
  'c-p-dias': 'pesos.dias', 'c-p-competencia': 'pesos.competencia', 'c-p-valor': 'pesos.valor', 'c-p-linea': 'pesos.linea',
  'c-valor-min': 'valorMinimo', 'c-valor-max': 'valorMaximo', 'c-plazo-max': 'plazoMaximoDias', 'c-competencia-max': 'competenciaMaxima',
  'c-corto': 'plazoCortoDias', 'c-por-cerrar': 'porCerrarDias', 'c-pronto': 'cierranProntoHoras', 'c-bono': 'bonoDepartamento',
  'c-dias-atras': 'consulta.diasAtras', 'c-destacados': 'aviso.destacados',
  'c-hora-puntaje': 'cadaHora.puntaje', 'c-hora-desde': 'cadaHora.desde', 'c-hora-hasta': 'cadaHora.hasta',
};
const TEXTOS = { 'c-hora-consulta': 'consulta.hora', 'c-hora': 'aviso.hora', 'c-tecnico': 'aviso.responsableTecnico' };
const CASILLAS = { 'c-activo': 'aviso.activo', 'c-whatsapp': 'aviso.whatsapp', 'c-hora-activa': 'cadaHora.activa' };
const leerRuta = (o, ruta) => ruta.split('.').reduce((x, k) => x[k], o);
const ponerRuta = (o, ruta, v) => { const [a, b] = ruta.split('.'); if (b) (o[a] ??= {})[b] = v; else o[a] = v; };

function pintarConfig() {
  const { vigilancia: g, alerta: al } = estado.ajustes;
  for (const [id, ruta] of Object.entries({ ...NUMEROS, ...TEXTOS })) $(`#${id}`).value = leerRuta(g, ruta);
  for (const [id, ruta] of Object.entries(CASILLAS)) $(`#${id}`).checked = leerRuta(g, ruta);
  $('#c-correos').value = g.aviso.correos.join(', ');
  $('#c-dias').innerHTML = DIAS_SEMANA.map((d, i) => `<label><input type="checkbox" value="${i}" ${g.aviso.dias.includes(i) ? 'checked' : ''}> ${d}</label>`).join('');
  $('#lineas').innerHTML = g.lineas.map(editorLinea).join('');
  $('#c-deptos').innerHTML = DEPARTAMENTOS.map((d) => `<label><input type="checkbox" value="${esc(d)}" ${g.departamentosPreferidos.includes(d) ? 'checked' : ''}> ${esc(d)}</label>`).join('');
  const falta = !estado.info.correo ? 'El correo no está configurado en este servidor (faltan las variables AWS_… de Amazon SES): el aviso diario no saldrá por correo.'
    : !g.aviso.correos.length ? 'Aún no hay destinatarios: escriba al menos un correo para que el aviso diario salga.' : '';
  $('#aviso-correo').textContent = falta;
  $('#aviso-correo').hidden = !falta;

  $('#c-telefonos').value = (al.telefonos || []).join(', ');
  $(`input[name="c-canal"][value="${al.canal === 'web' ? 'web' : 'meta'}"]`).checked = true;
  $('#c-plantilla').value = al.plantilla || '';
  $('#c-idioma').value = al.idioma || 'es';
  $('#c-max').value = al.maxMensajes || 10;
  $('#c-max-web').value = al.maxProcesosWeb || 15;
  estado.gruposMarcados = new Map((al.grupos || []).map((x) => [x.id, x.nombre]));
  pintarGrupos();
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
    aviso = 'La API oficial no está configurada en este servidor (<code>WHATSAPP_PHONE_NUMBER_ID</code> y <code>WHATSAPP_ACCESS_TOKEN</code>). Mientras tanto, el aviso solo sale por correo.';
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

$('#btn-add-linea').addEventListener('click', () => {
  $('#lineas').insertAdjacentHTML('beforeend', editorLinea({
    id: `linea-${Date.now()}`, nombre: 'Nueva línea', peso: 5, color: '#495057', activo: true, palabras: [], codigos: [], exclusiones: [],
  }));
});
$('#lineas').addEventListener('click', (e) => {
  if (e.target.dataset.acc === 'quitar' && confirm('¿Quitar esta línea?')) e.target.closest('.linea-ed').remove();
});

function leerConfig() {
  const vigilancia = {
    lineas: $$('#lineas .linea-ed').map((el) => {
      const c = (k) => $(`[data-f="${k}"]`, el);
      return {
        id: el.dataset.id, nombre: c('nombre').value, peso: c('peso').value, color: c('color').value, activo: c('activo').checked,
        palabras: separar(c('palabras').value), codigos: separar(c('codigos').value), exclusiones: separar(c('exclusiones').value),
      };
    }),
    departamentosPreferidos: $$('#c-deptos input:checked').map((i) => i.value),
  };
  for (const [id, ruta] of Object.entries({ ...NUMEROS, ...TEXTOS })) ponerRuta(vigilancia, ruta, $(`#${id}`).value);
  for (const [id, ruta] of Object.entries(CASILLAS)) ponerRuta(vigilancia, ruta, $(`#${id}`).checked);
  vigilancia.aviso.correos = separar($('#c-correos').value);
  vigilancia.aviso.dias = $$('#c-dias input:checked').map((i) => Number(i.value));
  return {
    vigilancia,
    alerta: {
      canal: canalElegido(),
      telefonos: separar($('#c-telefonos').value),
      grupos: [...(estado.gruposMarcados || new Map())].map(([id, nombre]) => ({ id, nombre })),
      plantilla: $('#c-plantilla').value.trim(),
      idioma: $('#c-idioma').value.trim() || 'es',
      maxMensajes: Number($('#c-max').value) || 10,
      maxProcesosWeb: Number($('#c-max-web').value) || 15,
    },
  };
}

/** Guarda lo que está en pantalla. Devuelve false si hay algo por corregir. */
async function guardarConfig() {
  const datos = leerConfig();
  const { lineas, aviso } = datos.vigilancia;
  if (!lineas.some((l) => l.activo && (l.palabras.length || l.codigos.length))) { toast('Deje al menos una línea activa con palabras o códigos', true); return false; }
  if (!aviso.dias.length) { toast('Marque al menos un día para el aviso, o desactívelo', true); return false; }
  estado.ajustes = await api('/api/ajustes', { method: 'PUT', body: datos });
  const perdidos = aviso.correos.filter((c) => !estado.ajustes.vigilancia.aviso.correos.includes(c));
  pintarConfig();
  pintarFiltrosBusqueda();
  if (perdidos.length) { toast(`Guardado, pero estos correos no son válidos: ${perdidos.join(', ')}`, true); return false; }
  return true;
}

$('#form-config').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    if (await guardarConfig()) toast('Configuración guardada. Las líneas y los filtros se aplican en la siguiente consulta.');
  } catch (err) {
    toast(err.message, true);
  }
});

$('#btn-restaurar').addEventListener('click', async () => {
  if (!confirm('¿Volver a las líneas, pesos y umbrales iniciales? Se conservan los destinatarios, las horas y WhatsApp.')) return;
  try {
    estado.ajustes = await api('/api/ajustes/restaurar', { method: 'POST' });
    pintarConfig();
    pintarFiltrosBusqueda();
    toast('Valores iniciales restaurados');
  } catch (err) { toast(err.message, true); }
});

$('#btn-vista-aviso').addEventListener('click', async () => {
  try {
    const { asunto, html } = await api('/api/aviso/vista');
    $('#aviso-asunto').textContent = asunto;
    $('#aviso-html').srcdoc = html;
    $('#dialogo-aviso').showModal();
  } catch (err) { toast(err.message, true); }
});

$('#btn-probar-correo').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    const { enviado } = await api('/api/aviso/probar', { method: 'POST' });
    toast(`Prueba enviada a ${enviado}`);
  } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
});

$('#btn-probar').addEventListener('click', async (e) => {
  e.target.disabled = true;
  try {
    // Guarda primero para probar con lo que está en pantalla.
    if (!(await guardarConfig())) return;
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
      <td class="num">${f.encontrados ?? '—'}</td>
      <td class="num">${f.nuevos ?? '—'}</td>
      <td>${f.datasetActualizado ? esc(fmtFecha(f.datasetActualizado)) : '—'}</td>
      <td>${f.ultimaPublicacion ? esc(fmtFecha(fechaUtc(f.ultimaPublicacion))) : '—'}</td>
      <td>${esc(f.error || (f.fin ? '' : 'en curso…'))}</td>
    </tr>`).join('') : '<tr><td colspan="7" class="ayuda">Aún no hay consultas.</td></tr>';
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
    [estado.ajustes] = await Promise.all([api('/api/ajustes'), api('/api/estado').then((i) => { estado.info = i; })]);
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
  // Panorama: por defecto, el mes en curso.
  const hoy = new Date();
  $('#p-desde').value = new Date(hoy.getFullYear(), hoy.getMonth(), 1).toLocaleDateString('en-CA');
  $('#p-hasta').value = hoy.toLocaleDateString('en-CA');
  cargarFrescura();
  window.addEventListener('hashchange', navegar);
  navegar();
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
