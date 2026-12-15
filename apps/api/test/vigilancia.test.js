import assert from 'node:assert/strict';
import { test } from 'node:test';
import { esHabil, festivos, habilesEntre, pesosCompletos } from '@secop/shared';
import { VIGILANCIA, normalizarVigilancia } from '../src/defaults.js';
import { normalizar } from '../src/secop.js';
import {
  clasificar, diasOtorgados, diasParaCierre, motivoFuera, puntuar, unirFases,
} from '../src/vigilancia.js';

const cfg = normalizarVigilancia(VIGILANCIA);
const AHORA = Date.parse('2026-12-09T06:30:00-05:00'); // miércoles
const proceso = (x = {}) => ({
  id: 'R1', nombre: 'Campaña de prevención en salud mental', descripcion: '', codigos: [], estado: 'Publicado', apertura: 'Abierto',
  adjudicado: false, precioBase: 48_000_000, publicado: '2026-12-09T14:00:00', cierre: '2026-12-14T17:00:00.000', manifestaciones: 0, respuestas: 0, ...x,
});
const ids = (c) => c.lineas.map((l) => l.id);

test('festivos de Colombia 2026 y 2027', () => {
  assert.deepEqual([...festivos(2026)].sort(), [
    '2026-01-01', '2026-01-12', '2026-03-23', '2026-04-02', '2026-04-03', '2026-05-01', '2026-05-18', '2026-06-08', '2026-06-15',
    '2026-06-29', '2026-07-20', '2026-08-07', '2026-08-17', '2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25',
  ]);
  assert.ok(festivos(2027).has('2027-03-25') && festivos(2027).has('2027-03-26'));
});

test('días hábiles', () => {
  assert.equal(habilesEntre('2026-12-09', '2026-12-10'), 1); // publicado hoy, cierra mañana
  assert.equal(habilesEntre('2026-12-09', '2026-12-09'), 0);
  assert.equal(habilesEntre('2026-12-04', '2026-12-09'), 2); // fin de semana y el festivo del 8
  assert.equal(habilesEntre('2026-12-11', '2026-12-09'), 0);
  assert.equal(esHabil('2026-12-08'), false);
});

test('la publicación viene en UTC y el cierre en hora de Colombia', () => {
  // 10 dic 02:00 UTC = 9 dic 9 p. m. en Bogotá
  assert.equal(diasOtorgados(proceso({ publicado: '2026-12-10T02:00:00', cierre: '2026-12-10T10:00:00.000' })), 1);
  assert.equal(diasParaCierre(proceso({ cierre: '2026-12-09T06:00:00.000' }), AHORA), -1);
  assert.equal(diasParaCierre(proceso({ cierre: '2026-12-09T07:00:00.000' }), AHORA), 0);
});

test('clasifica por palabra, plural, sin tildes y por código', () => {
  assert.deepEqual(ids(clasificar(proceso(), cfg.lineas)), ['salud']);
  assert.deepEqual(ids(clasificar(proceso({ nombre: 'ATENCION A PERSONAS MAYORES' }), cfg.lineas)), ['mayores']);
  assert.deepEqual(ids(clasificar(proceso({ nombre: 'Servicio', codigos: ['85101501'] }), cfg.lineas)), ['salud']);
  assert.deepEqual(ids(clasificar(proceso({ nombre: 'Servicio', codigos: ['85111500'] }), cfg.lineas)), []);
  assert.deepEqual(ids(clasificar(proceso({ nombre: 'Desarrollo de software para capacitación' }), cfg.lineas)), ['software', 'capacitacion']);
  assert.deepEqual(ids(clasificar(proceso({ nombre: 'Epicentro' }), cfg.lineas)), []); // "PIC" solo como palabra completa
});

test('la exclusión saca de su línea, no de las demás', () => {
  const c = clasificar(proceso({ nombre: 'Taller de prevención y suministro de medicamentos' }), cfg.lineas);
  assert.deepEqual(ids(c), ['capacitacion']);
  assert.deepEqual(c.excluidas, [{ id: 'salud', palabra: 'medicamentos' }]);
});

test('filtros de la sección 4.2', () => {
  const motivo = (x) => { const p = proceso(x); return motivoFuera(p, clasificar(p, cfg.lineas), cfg, AHORA); };
  assert.equal(motivo(), null);
  assert.equal(motivo({ precioBase: 3_000_000 }), null);
  assert.match(motivo({ precioBase: 2_999_999 }), /mínimo/);
  assert.match(motivo({ precioBase: 0 }), /Sin valor/);
  assert.match(motivo({ cierre: null }), /No recibe ofertas/);
  assert.match(motivo({ cierre: '2026-12-09T06:00:00.000' }), /Ya cerró/);
  assert.match(motivo({ estado: 'Seleccionado' }), /Seleccionado/);
  assert.match(motivo({ apertura: 'Cerrado' }), /Cerrado/);
  assert.match(motivo({ nombre: 'Campaña y dotación' }), /exclusión «dotación»/);
});

test('puntaje: extremos, neutros y suma del detalle', () => {
  const linea = [{ id: 'salud', por: [] }];
  const mejor = puntuar(proceso({ lineas: linea, precioBase: 900_000_000, cierre: '2027-01-20T10:00:00.000' }), cfg, AHORA);
  assert.equal(mejor.puntaje, 100);
  const peor = puntuar(proceso({ lineas: [], precioBase: 3_000_000, cierre: '2026-12-09T10:00:00.000', respuestas: 40 }), cfg, AHORA);
  assert.equal(peor.puntaje, 0);
  const p = puntuar(proceso({ lineas: linea, manifestaciones: null, respuestas: null }), cfg, AHORA);
  assert.equal(p.detallePuntaje.find((f) => f.id === 'competencia').puntos, 13); // neutro: la mitad de 25
  assert.equal(p.detallePuntaje.reduce((s, f) => s + f.puntos, 0), p.puntaje);
  const preferido = puntuar(proceso({ lineas: linea, departamento: 'Boyacá' }), { ...cfg, departamentosPreferidos: ['Boyacá'] }, AHORA);
  assert.equal(preferido.puntaje, puntuar(proceso({ lineas: linea }), cfg, AHORA).puntaje + 10);
});

test('la fase anterior en evaluación no cierra el proceso', () => {
  const p = unirFases([
    proceso({ id: 'A', estado: 'Evaluación', publicado: '2026-11-27T16:00:00', respuestas: 3, url: 'u' }),
    proceso({ id: 'B', estado: 'Publicado', publicado: '2026-12-09T11:00:00', respuestas: 0, url: '' }),
    proceso({ id: 'C', estado: 'Borrador', publicado: '2026-12-10T11:00:00' }),
  ]);
  assert.equal(p.id, 'B');
  assert.equal(p.publicadoInicial, '2026-11-27T16:00:00');
  assert.equal(p.respuestas, 3);
  assert.equal(p.url, 'u');
});

test('valor en pesos con separador de miles', () => {
  assert.equal(pesosCompletos(45_000_000), '$45.000.000');
});

test('códigos UNSPSC sin prefijo', () => {
  assert.deepEqual(normalizar({ codigo_principal_de_categoria: 'V1.80111500', categorias_adicionales: 'V172141500, V180111500' }).codigos, ['80111500', '72141500']);
  assert.deepEqual(normalizar({ codigo_principal_de_categoria: 'UNSPECIFIED', categorias_adicionales: 'No definido' }).codigos, []);
});

test('una configuración incompleta o mal escrita vuelve a valores usables', () => {
  const c = normalizarVigilancia({ pesos: { dias: 0, competencia: 0, valor: 0, linea: 0 }, aviso: { hora: '99:00', correos: ['a@b.co', 'malo'] }, valorMinimo: '' });
  assert.deepEqual(c.pesos, VIGILANCIA.pesos);
  assert.equal(c.aviso.hora, '06:30');
  assert.deepEqual(c.aviso.correos, ['a@b.co']);
  assert.equal(c.valorMinimo, 3_000_000);
});
