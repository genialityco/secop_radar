// Tablero: vistas Hoy, Por cerrar, Abiertos y Mis procesos, con filtros, seguimiento y exportación.
import {
  ESTADOS_EN_CURSO, ESTADOS_INTERNOS, ETIQUETA_ESTADO, fechaColombia, fechaCorta, fechaUtc, MOTIVOS_DESCARTE, pesos,
} from '@secop/shared';
import { api } from './api.js';
import { ficha } from './ficha.js';
import {
  $, $$, activarTooltip, descargarCsv, esc, estado, lineaPorId, opcionesConConteo, plegar, toast,
} from './ui.js';

const t = {
  procesos: [], ultima: null, hoy: '', vista: 'hoy', unica: null, otroEstado: null, pagina: 1, visibles: [],
};
const cfg = () => estado.ajustes.vigilancia;
const cierreMs = (p) => fechaColombia(p.cierre)?.getTime() ?? Infinity;
const cierraPronto = (p) => p.abierto && cierreMs(p) - Date.now() <= cfg().cierranProntoHoras * 3.6e6;
const porPuntaje = (a, b) => b.puntaje - a.puntaje || cierreMs(a) - cierreMs(b);
const porCierre = (a, b) => cierreMs(a) - cierreMs(b) || b.puntaje - a.puntaje;

const VISTAS = {
  hoy: {
    nombre: 'Hoy',
    orden: porPuntaje,
    incluye: (p) => p.abierto && p.diaDeteccion === t.ultima?.dia,
    ayuda: () => `Procesos nuevos de la última consulta${t.ultima ? ` (${fechaCorta(`${t.ultima.dia}T12:00:00-05:00`, { conHora: false })})` : ''}, de mayor a menor prioridad.`,
    vacio: () => (t.ultima ? 'La última consulta no encontró procesos nuevos.' : 'Aún no se ha consultado SECOP. Pulse «Revisar SECOP ahora».'),
  },
  'por-cerrar': {
    nombre: 'Por cerrar',
    orden: porCierre,
    incluye: (p) => p.abierto && p.diasCierre <= cfg().porCerrarDias,
    ayuda: () => `Abiertos que cierran en ${cfg().porCerrarDias} días hábiles o menos y no están descartados. El más próximo, primero.`,
    vacio: () => 'Nada cierra en los próximos días.',
  },
  abiertos: {
    nombre: 'Abiertos',
    orden: porPuntaje,
    incluye: (p) => p.abierto,
    ayuda: () => 'Todo lo abierto en nuestras líneas, de mayor a menor prioridad.',
    vacio: () => 'No hay procesos abiertos en nuestras líneas.',
  },
  'mis-procesos': {
    nombre: 'Mis procesos',
    orden: (a, b) => (a.responsable || '￿').localeCompare(b.responsable || '￿', 'es') || porCierre(a, b),
    incluye: (p) => ESTADOS_EN_CURSO.includes(p.estadoInterno),
    ayuda: () => 'Lo que el equipo tiene en Revisar, Me interesa u Ofertado, por responsable y fecha de cierre.',
    vacio: () => 'Nadie ha tomado procesos todavía. Cambie el estado de una ficha a Revisar o Me interesa.',
  },
};
export const VISTAS_TABLERO = Object.keys(VISTAS);

// ---------- carga ----------
async function cargar() {
  const r = await api('/api/tablero');
  t.procesos = r.procesos;
  t.ultima = r.ultimaConsulta;
  t.hoy = r.hoy;
}

/** ruta: una vista ("hoy") o una ficha ("proceso/CO1.REQ.123"). */
export async function mostrarTablero(ruta) {
  const [vista, id] = ruta.split('/');
  if (!t.hoy) $('#lista').innerHTML = '<div class="cargando">Cargando…</div>';
  try {
    if (vista === 'proceso') {
      t.unica = null;
      const [p] = await Promise.all([api(`/api/procesos/${encodeURIComponent(decodeURIComponent(id || ''))}`), cargar()]);
      t.unica = p;
    } else {
      t.unica = null;
      if (t.vista !== vista) t.pagina = 1;
      t.vista = vista;
      await cargar();
    }
    pintarResumen();
    pintar();
  } catch (e) {
    $('#tablero-lista').hidden = vista === 'proceso';
    $('#volver').hidden = vista !== 'proceso';
    $('#paginacion').hidden = true;
    $('#lista').innerHTML = `<div class="vacio">${esc(e.message)}</div>`;
  }
}

const esActivo = (e) => e === 'nuevo' || ESTADOS_EN_CURSO.includes(e);

function reemplazar(p) {
  t.procesos = t.procesos.filter((x) => x.id !== p.id);
  if (esActivo(p.estadoInterno)) t.procesos.push(p);
  if (t.otroEstado) t.otroEstado.lista = t.otroEstado.lista.map((x) => (x.id === p.id ? p : x)).filter((x) => x.estadoInterno === t.otroEstado.estado);
  if (t.unica?.id === p.id) t.unica = p;
}
const buscar = (id) => [t.unica, ...t.procesos, ...(t.otroEstado?.lista || [])].find((p) => p?.id === id);

// ---------- resumen ----------
function pintarResumen() {
  const abiertos = t.procesos.filter(VISTAS.abiertos.incluye);
  const urgentes = abiertos.filter(cierraPronto).length;
  const valor = abiertos.reduce((s, p) => s + (p.precioBase || 0), 0);
  const esHoy = t.ultima?.dia === t.hoy;
  const kpi = (v, texto, vista, extra = '') => `<a class="kpi ${extra}" href="#${vista}"><span class="v">${v}</span><span class="l">${esc(texto)}</span></a>`;
  $('#resumen').innerHTML = [
    kpi(t.procesos.filter(VISTAS.hoy.incluye).length, esHoy || !t.ultima ? 'Procesos nuevos hoy' : 'Nuevos en la última consulta', 'hoy'),
    kpi(abiertos.length, 'Abiertos en nuestras líneas', 'abiertos'),
    kpi(urgentes, `Cierran en ${cfg().cierranProntoHoras} horas`, 'por-cerrar', `urgentes${urgentes ? ' alerta' : ''}`),
    kpi(valor ? pesos(valor) : '$0', 'Valor total abierto', 'abiertos'),
  ].join('');

  const avisos = [
    t.ultima && !esHoy ? `La última consulta que terminó bien fue el ${fechaCorta(t.ultima.fin)}.` : '',
    t.ultima?.atraso || '',
  ].filter(Boolean);
  $('#aviso-datos').hidden = !avisos.length;
  $('#aviso-datos').textContent = avisos.join(' ');
  $('#vistas').innerHTML = Object.entries(VISTAS)
    .map(([id, v]) => `<a href="#${id}" data-vista="${id}">${v.nombre} <span>${t.procesos.filter(v.incluye).length}</span></a>`).join('');
  const yo = estado.info.usuario?.nombre || estado.info.usuario?.email;
  $('#responsables').innerHTML = [...new Set([yo, ...t.procesos.map((p) => p.responsable)].filter(Boolean))].map((r) => `<option value="${esc(r)}">`).join('');
}

// La cifra de 48 horas lleva a Por cerrar con ese filtro puesto; las demás, a su vista sin filtros.
$('#resumen').addEventListener('click', (e) => {
  const k = e.target.closest('.kpi');
  if (!k) return;
  vaciarFiltros();
  $('#f-urgentes').checked = k.classList.contains('urgentes');
  if (location.hash === k.getAttribute('href')) pintar();
});

// ---------- filtros ----------
const CAMPOS = ['f-texto', 'f-linea', 'f-depto', 'f-estado', 'f-responsable', 'f-valor-min', 'f-valor-max', 'f-urgentes', 'f-cortos'];
const SIN_RESPONSABLE = '(sin asignar)';
const valor = (id) => { const el = $(`#${id}`); return el.type === 'checkbox' ? el.checked : el.value; };

function vaciarFiltros() {
  for (const id of CAMPOS) { const el = $(`#${id}`); if (el.type === 'checkbox') el.checked = false; else el.value = ''; }
  t.otroEstado = null;
  t.pagina = 1;
}

function filtrar(base) {
  const f = Object.fromEntries(CAMPOS.map((id) => [id.slice(2), valor(id)]));
  const texto = plegar(f.texto.trim());
  const min = Number(f['valor-min']) || 0;
  const max = Number(f['valor-max']) || Infinity;
  return base.filter((p) => (!texto || plegar(`${p.nombre} ${p.entidad} ${p.descripcion} ${p.referencia} ${p.ciudad}`).includes(texto))
    && (!f.linea || p.lineas?.some((l) => l.id === f.linea))
    && (!f.depto || p.departamento === f.depto)
    && (!f.estado || p.estadoInterno === f.estado)
    && (!f.responsable || (p.responsable || SIN_RESPONSABLE) === f.responsable)
    && (p.precioBase || 0) >= min && (p.precioBase || 0) <= max
    && (!f.urgentes || cierraPronto(p))
    && (!f.cortos || p.plazoCorto));
}

function pintarOpciones(base) {
  opcionesConConteo($('#f-linea'), base.length, base.flatMap((p) => (p.lineas || []).map((l) => [l.id, lineaPorId(l.id)?.nombre || l.id])), 'Todas');
  opcionesConConteo($('#f-depto'), base.length, base.map((p) => [p.departamento, p.departamento]), 'Todos');
  opcionesConConteo($('#f-responsable'), base.length, base.map((p) => p.responsable || SIN_RESPONSABLE).map((r) => [r, r]), 'Todos');
  const sel = $('#f-estado');
  const actual = sel.value;
  const opcion = (e) => `<option value="${e}">${ETIQUETA_ESTADO[e]}</option>`;
  sel.innerHTML = `<option value="">Todos los activos</option>${ESTADOS_INTERNOS.filter(esActivo).map(opcion).join('')}
    <optgroup label="Fuera del tablero">${ESTADOS_INTERNOS.filter((e) => !esActivo(e)).map(opcion).join('')}</optgroup>`;
  sel.value = actual;
}

// ---------- lista ----------
function pintar() {
  $('#tablero-lista').hidden = Boolean(t.unica);
  $('#volver').hidden = !t.unica;
  if (t.unica) {
    $('#paginacion').hidden = true;
    $('#lista').innerHTML = ficha(t.unica, { abierta: true });
    return;
  }
  const vista = VISTAS[t.vista];
  for (const a of $$('#vistas a')) {
    if (a.dataset.vista === t.vista) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  $('#vista-ayuda').textContent = t.otroEstado
    ? `Todos los procesos en estado «${ETIQUETA_ESTADO[t.otroEstado.estado]}», sin importar la vista.` : vista.ayuda();
  $('#f-urgentes-texto').textContent = `Solo los que cierran en ${cfg().cierranProntoHoras} h`;

  const base = t.otroEstado ? t.otroEstado.lista : t.procesos.filter(vista.incluye);
  pintarOpciones(base);
  t.visibles = filtrar(base).sort(t.otroEstado ? (a, b) => porCierre(b, a) : vista.orden);
  const total = t.visibles.length;
  const suma = t.visibles.reduce((s, p) => s + (p.precioBase || 0), 0);
  $('#f-resumen').textContent = base.length ? `${total} de ${base.length}${suma ? ` · ${pesos(suma)}` : ''}` : '';
  $('#f-descartar').hidden = !total || Boolean(t.otroEstado) || !CAMPOS.some(valor);
  $('#f-descartar').textContent = `Descartar los ${total} filtrados`;
  $('#f-exportar').disabled = !total;

  const tamano = Number($('#pag-tamano').value);
  const paginas = Math.max(1, Math.ceil(total / tamano));
  t.pagina = Math.min(Math.max(1, t.pagina), paginas);
  let grupo = null;
  $('#lista').innerHTML = t.visibles.slice((t.pagina - 1) * tamano, t.pagina * tamano).map((p) => {
    const responsable = p.responsable || 'Sin asignar';
    const titulo = t.vista === 'mis-procesos' && !t.otroEstado && responsable !== grupo ? `<h2 class="grupo">${esc(responsable)}</h2>` : '';
    grupo = responsable;
    return titulo + ficha(p);
  }).join('') || `<div class="vacio">${base.length || t.otroEstado ? 'Ningún proceso cumple estos filtros.' : esc(vista.vacio())}</div>`;
  pintarPaginacion(total, paginas, tamano);
}

/** Números de página con "…": 1 … 4 5 [6] 7 8 … 20 */
function numerosPagina(actual, total) {
  const nums = [...new Set([1, total, actual - 2, actual - 1, actual, actual + 1, actual + 2])].filter((x) => x >= 1 && x <= total).sort((a, b) => a - b);
  return nums.flatMap((x, i) => (i && x - nums[i - 1] > 1 ? [x - nums[i - 1] === 2 ? x - 1 : '…', x] : [x]));
}

function pintarPaginacion(total, paginas, tamano) {
  $('#paginacion').hidden = total <= 10;
  $('#pag-info').textContent = `${(t.pagina - 1) * tamano + 1}–${Math.min(total, t.pagina * tamano)} de ${total}`;
  const boton = (p, texto, etiqueta, { actual = false, deshabilitado = false } = {}) => `<button type="button" class="btn peq${actual ? ' primario' : ''}" data-pagina="${p}" aria-label="${etiqueta}" ${deshabilitado ? 'disabled' : ''} ${actual ? 'aria-current="page"' : ''}>${texto}</button>`;
  $('#pag-botones').innerHTML = paginas <= 1 ? '' : [
    boton(t.pagina - 1, '‹ Anterior', 'Página anterior', { deshabilitado: t.pagina === 1 }),
    ...numerosPagina(t.pagina, paginas).map((x) => (x === '…' ? '<span class="pag-puntos">…</span>' : boton(x, x, `Página ${x}`, { actual: x === t.pagina }))),
    boton(t.pagina + 1, 'Siguiente ›', 'Página siguiente', { deshabilitado: t.pagina === paginas }),
  ].join('');
}

// ---------- descartar (siempre con motivo) ----------
function pedirMotivo(titulo) {
  const d = $('#dialogo-descarte');
  $('#descarte-titulo').textContent = titulo;
  $('#descarte-motivos').innerHTML = Object.entries(MOTIVOS_DESCARTE)
    .map(([id, nombre], i) => `<label class="check"><input type="radio" name="motivo" value="${id}" ${i ? '' : 'checked'}> ${esc(nombre)}</label>`).join('');
  d.returnValue = '';
  d.showModal();
  return new Promise((resolver) => {
    d.addEventListener('close', () => resolver(d.returnValue === 'ok' ? $('input[name="motivo"]:checked', d).value : null), { once: true });
  });
}

// ---------- eventos ----------
activarTooltip($('#lista'));

const escrito = (el) => ['search', 'number'].includes(el.type);
let espera;
$('#filtros').addEventListener('input', (e) => {
  if (!escrito(e.target)) return;
  clearTimeout(espera);
  espera = setTimeout(() => { t.pagina = 1; pintar(); }, 200);
});
$('#filtros').addEventListener('change', async (e) => {
  if (escrito(e.target)) return;
  t.pagina = 1;
  if (e.target.id === 'f-estado') {
    const elegido = e.target.value;
    t.otroEstado = null;
    if (elegido && !esActivo(elegido)) {
      $('#lista').innerHTML = '<div class="cargando">Cargando…</div>';
      try {
        t.otroEstado = { estado: elegido, lista: await api(`/api/procesos?estado=${elegido}`) };
      } catch (err) { e.target.value = ''; toast(err.message, true); }
    }
  }
  pintar();
});
$('#f-limpiar').addEventListener('click', () => { vaciarFiltros(); pintar(); });
$('#pag-tamano').addEventListener('change', () => { t.pagina = 1; pintar(); });
$('#pag-botones').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pagina]');
  if (!b || b.disabled) return;
  t.pagina = Number(b.dataset.pagina);
  pintar();
  $('#lista').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('#volver').addEventListener('click', () => { location.hash = t.vista; });

$('#lista').addEventListener('change', async (e) => {
  const { campo } = e.target.dataset;
  if (!campo) return;
  const { id } = e.target.closest('.ficha').dataset;
  const esEstado = campo === 'estadoInterno';
  const anterior = buscar(id)?.estadoInterno;
  const cuerpo = { [campo]: e.target.value };
  if (cuerpo.estadoInterno === 'descartado') {
    cuerpo.motivoDescarte = await pedirMotivo('¿Por qué se descarta?');
    if (!cuerpo.motivoDescarte) { e.target.value = anterior; return; }
  }
  try {
    reemplazar(await api(`/api/procesos/${encodeURIComponent(id)}`, { method: 'PATCH', body: cuerpo }));
    toast(esEstado ? `Marcado como ${ETIQUETA_ESTADO[cuerpo.estadoInterno]}` : 'Guardado');
    pintarResumen();
    if (esEstado) pintar(); // notas y responsable no redibujan: se podría estar escribiendo en otra ficha
    else for (const a of $$('#vistas a')) if (a.dataset.vista === t.vista && !t.unica) a.setAttribute('aria-current', 'page');
  } catch (err) {
    if (esEstado) e.target.value = anterior;
    toast(err.message, true);
  }
});

$('#f-descartar').addEventListener('click', async (e) => {
  const ids = t.visibles.map((p) => p.id);
  const motivoDescarte = await pedirMotivo(`Descartar ${ids.length} procesos (todas las páginas). ¿Por qué?`);
  if (!motivoDescarte) return;
  e.target.disabled = true;
  try {
    const r = await api('/api/procesos/lote', { method: 'POST', body: { ids, estadoInterno: 'descartado', motivoDescarte } });
    toast(`${r.actualizados.length} descartados${r.errores ? ` · ${r.errores} no se pudieron cambiar` : ''}`, Boolean(r.errores));
    await cargar();
    pintarResumen();
    pintar();
  } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
});

$('#f-exportar').addEventListener('click', () => {
  const fecha = (d) => (d ? d.toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).slice(0, 16) : '');
  const paraCerrar = (p) => (p.diasCierre === null ? '' : p.diasCierre < 0 ? 'cerrado' : p.diasCierre);
  descargarCsv(`secop-${t.otroEstado?.estado || t.vista}-${t.hoy}.csv`, [
    'Prioridad', 'Líneas', 'Proceso', 'Entidad', 'Ciudad', 'Departamento', 'Valor', 'Publicado', 'Cierre', 'Días hábiles para cerrar', 'Días hábiles otorgados',
    'Plazo corto', 'Visualizaciones', 'Interesados', 'Ofertas', 'Modalidad', 'Duración', 'UNSPSC', 'Referencia', 'Estado', 'Responsable', 'Notas', 'Descripción', 'Enlace',
  ], t.visibles.map((p) => [
    p.puntaje, (p.lineas || []).map((l) => lineaPorId(l.id)?.nombre || l.id).join(', '), p.nombre, p.entidad, p.ciudad, p.departamento, p.precioBase ?? '',
    fecha(fechaUtc(p.publicadoInicial || p.publicado)), fecha(fechaColombia(p.cierre)), paraCerrar(p), p.diasOtorgados ?? '',
    p.plazoCorto ? 'Sí' : 'No', p.visualizaciones ?? '', p.manifestaciones ?? '', p.respuestas ?? '', p.modalidad, p.duracion, (p.codigos || []).join(', '),
    p.referencia, ETIQUETA_ESTADO[p.estadoInterno], p.responsable, p.notas, p.descripcion, p.url,
  ]));
});
