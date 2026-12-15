// Flujo completo con SECOP y el correo simulados: consulta → tablero → aviso.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { diaColombia } from '@secop/shared';
import { col, contador, vaciar } from './firestore-memoria.js';
import { avisoPorReponer, expresiones, turnoAviso } from '../src/alertas.js';
import { enviarAviso } from '../src/aviso.js';
import { ejecutarConsulta } from '../src/consulta.js';
import { VIGILANCIA } from '../src/defaults.js';
import {
  actualizarSeguimiento, getAjustes, getUltimaConsulta, leerFuera, obtenerProceso, procesosActivos, setAjustes,
} from '../src/store.js';

const DIA = 86_400_000;
const utc = (ms) => new Date(ms).toISOString().slice(0, 23);
const colombia = (ms) => utc(ms - 5 * 3_600_000);
const fila = (n, x = {}) => ({
  id_del_proceso: `CO1.REQ.${n}`, id_del_portafolio: `CO1.BDOS.${n}`, referencia_del_proceso: `REF-${n}`, entidad: 'Alcaldía', departamento_entidad: 'Meta',
  nombre_del_procedimiento: 'Taller de salud mental', descripci_n_del_procedimiento: 'x', estado_del_procedimiento: 'Publicado',
  estado_de_apertura_del_proceso: 'Abierto', modalidad_de_contratacion: 'Mínima cuantía', precio_base: '50000000', adjudicado: 'No',
  fecha_de_publicacion_del: utc(Date.now() - 3_600_000), fecha_de_recepcion_de: colombia(Date.now() + 20 * DIA),
  proveedores_que_manifestaron: '0', respuestas_al_procedimiento: '0', urlproceso: { url: `https://x/?noticeUID=CO1.NTC.${n}` }, ...x,
});

let filas;
let secopFalla;
let correos;
let correoFalla;
SESv2Client.prototype.send = async ({ input }) => {
  if (correoFalla) throw new Error('clave inválida');
  const { Subject, Body } = input.Content.Simple;
  correos.push({ from: input.FromEmailAddress, to: input.Destination.ToAddresses, subject: Subject.Data, html: Body.Html.Data, text: Body.Text.Data, conjunto: input.ConfigurationSetName });
  return { MessageId: `m${correos.length}` };
};
globalThis.fetch = async (url) => {
  const u = new URL(url);
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
  if (secopFalla) return json({ message: 'caído' }, 400);
  if (u.pathname.startsWith('/api/views/')) return json({ rowsUpdatedAt: Date.now() / 1000 });
  if (u.pathname.includes('dmgg-8hin')) return json([]);
  const where = u.searchParams.get('$where') || '';
  if ((u.searchParams.get('$select') || '').startsWith('max(')) return json([{ ultima: utc(Date.now()) }]);
  const en = where.match(/^(id_del_\w+) in \((.*)\)$/);
  if (en) return json(filas.filter((f) => en[2].includes(`'${f[en[1]]}'`)));
  return json(Number(u.searchParams.get('$offset')) ? [] : filas);
};

const configurar = (aviso = {}) => setAjustes({ vigilancia: { aviso: { ...VIGILANCIA.aviso, whatsapp: false, correos: ['equipo@x.co'], responsableTecnico: 'tecnico@x.co', ...aviso } } });

beforeEach(async () => {
  vaciar();
  filas = [fila(1), fila(2, { precio_base: '1000000' }), fila(3, { nombre_del_procedimiento: 'Pavimentación' })];
  secopFalla = false; correoFalla = false; correos = [];
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'x', AWS_REGION: 'us-east-1', AWS_SES_EMAIL_FROM: 'r@x.co', AWS_SES_CONFIGURATION_SET: 'conjunto', WEB_URL: 'https://tablero',
  });
  await configurar();
});

test('guarda lo que cumple, aparta lo que no y no repite', async () => {
  const r = await ejecutarConsulta();
  assert.equal(r.nuevos, 1);
  const [p] = await procesosActivos();
  assert.deepEqual([p.id, p.estadoInterno, p.diaDeteccion], ['CO1.REQ.1', 'nuevo', diaColombia(Date.now())]);
  const fuera = await leerFuera(diaColombia(Date.now() - 3_600_000));
  assert.deepEqual(fuera.map((x) => [x.id, x.motivo]), [['CO1.REQ.2', 'Valor por debajo del mínimo']]);

  contador.escrituras = 0;
  assert.equal((await ejecutarConsulta()).nuevos, 0);
  assert.equal((await procesosActivos()).length, 1);
  assert.ok(contador.escrituras <= 5, `sin cambios casi no escribe (${contador.escrituras})`);
});

test('una fase nueva del mismo proceso actualiza la ficha, no crea otra', async () => {
  await ejecutarConsulta();
  await actualizarSeguimiento('CO1.REQ.1', { estadoInterno: 'interesante', responsable: 'Ana' });
  filas[0].estado_del_procedimiento = 'Evaluación';
  filas.push(fila(9, { id_del_portafolio: 'CO1.BDOS.1', fecha_de_publicacion_del: utc(Date.now()), fecha_de_recepcion_de: colombia(Date.now() + 25 * DIA) }));
  assert.equal((await ejecutarConsulta()).nuevos, 0);
  const activos = await procesosActivos();
  assert.equal(activos.length, 1);
  assert.deepEqual([activos[0].id, activos[0].idSecop, activos[0].estadoInterno, activos[0].responsable], ['CO1.REQ.1', 'CO1.REQ.9', 'interesante', 'Ana']);
  assert.deepEqual(activos[0].cambios.map((c) => c.campo), ['Cierre']);
});

test('una adenda que reabre un proceso vencido lo devuelve al tablero sin avisarlo como nuevo', async () => {
  await ejecutarConsulta();
  await enviarAviso();
  filas[0].fecha_de_recepcion_de = colombia(Date.now() - DIA);
  await ejecutarConsulta();
  assert.equal((await obtenerProceso('CO1.REQ.1')).estadoInterno, 'vencido');
  filas[0].fecha_de_recepcion_de = colombia(Date.now() + 10 * DIA);
  assert.equal((await ejecutarConsulta()).nuevos, 0);
  const p = await obtenerProceso('CO1.REQ.1');
  assert.deepEqual([p.estadoInterno, p.avisoPendiente], ['nuevo', false]);
});

test('un cambio de palabras se refleja en la siguiente consulta', async () => {
  await ejecutarConsulta();
  const { vigilancia } = await getAjustes();
  vigilancia.lineas.find((l) => l.id === 'turismo').palabras.push('pavimentación');
  await setAjustes({ vigilancia: { lineas: vigilancia.lineas.filter((l) => l.id === 'turismo') } });
  assert.equal((await ejecutarConsulta()).nuevos, 1);
  assert.deepEqual((await procesosActivos()).map((p) => p.id), ['CO1.REQ.3']);
});

test('si el correo falla, lo nuevo va en el siguiente aviso y no se repite después', async () => {
  await ejecutarConsulta();
  correoFalla = true;
  assert.equal((await enviarAviso()).correoOk, false);
  correoFalla = false;
  await enviarAviso();
  assert.match(correos[0].subject, /^SECOP hoy · 1 nuevo$/);
  assert.deepEqual([correos[0].from, correos[0].conjunto], ['Radar SECOP <r@x.co>', 'conjunto']);
  assert.match(correos[0].html, /https:\/\/tablero\/#proceso\/CO1\.REQ\.1/);
  await enviarAviso();
  assert.match(correos[1].subject, /Sin procesos nuevos/);
  assert.equal((await col.envios.get()).docs.filter((d) => d.get('ok')).length, 2);
});

test('si SECOP falla, el aviso lo dice y llega la alerta técnica', async () => {
  secopFalla = true;
  await turnoAviso();
  assert.deepEqual(correos.map((c) => [c.to[0], c.subject]), [
    ['tecnico@x.co', 'Radar SECOP · La consulta diaria a SECOP falló'],
    ['equipo@x.co', 'SECOP hoy · La consulta falló'],
  ]);
  await turnoAviso(); // el turno del día ya se usó
  assert.equal(correos.length, 2);
  assert.equal(await getUltimaConsulta(), null);
});

test('el aviso corre la consulta si la de la madrugada no corrió', async () => {
  await turnoAviso();
  assert.match(correos[0].subject, /1 nuevo/);
});

test('plazo corto que ya cerró: al registro y como conteo en el aviso', async () => {
  filas = [fila(1), fila(7, { fecha_de_publicacion_del: utc(Date.now() - 2 * DIA), fecha_de_recepcion_de: colombia(Date.now() - DIA) })];
  await ejecutarConsulta();
  assert.equal((await col.plazosCortos.get()).docs.length, 1);
  await enviarAviso();
  assert.match(correos[0].text, /1 proceso más dio 2 días hábiles o menos y ya había cerrado/);
  await enviarAviso();
  assert.doesNotMatch(correos[1].text, /ya había cerrado/);
});

test('descartar exige motivo y queda en el historial', async () => {
  await ejecutarConsulta();
  await assert.rejects(actualizarSeguimiento('CO1.REQ.1', { estadoInterno: 'descartado' }), /motivo/);
  const p = await actualizarSeguimiento('CO1.REQ.1', { estadoInterno: 'descartado', motivoDescarte: 'valor' }, { email: 'a@x.co' });
  assert.deepEqual([p.motivoDescarte, p.historial[0].motivo, p.historial[0].por], ['valor', 'Valor bajo', 'a@x.co']);
});

test('procesos de la versión anterior: se archivan si no son de una línea; "cotizando" pasa a "me interesa"', async () => {
  const viejo = { nombre: 'Novena navideña', descripcion: '', estado: 'Publicado', perfiles: [], puntaje: 21 };
  await col.procesos.doc('CO1.REQ.50').set({ ...viejo, id: 'CO1.REQ.50', estadoInterno: 'nuevo' });
  await col.procesos.doc('CO1.REQ.51').set({ ...viejo, id: 'CO1.REQ.51', estadoInterno: 'cotizando' });
  await ejecutarConsulta();
  assert.equal((await obtenerProceso('CO1.REQ.50')).estadoInterno, 'vencido');
  assert.equal((await obtenerProceso('CO1.REQ.51')).estadoInterno, 'interesante');
});

test('programación', () => {
  assert.deepEqual(expresiones(VIGILANCIA), { consulta: '30 5 * * *', aviso: '30 6 * * 0,1,2,3,4,5,6', horaria: null });
  const a = (h) => avisoPorReponer(VIGILANCIA, new Date(`2026-12-15T${h}:00-05:00`));
  assert.deepEqual([a('06:00'), a('06:45'), a('09:29'), a('11:00')], [false, true, true, false]);
});
