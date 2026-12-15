// Configuración inicial. Todo esto se edita desde la pestaña "Configuración", sin tocar código.
// Las líneas salen de la especificación "Vigilancia diaria de SECOP" (sección 3.1).
const lista = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const linea = (id, nombre, peso, color, palabras, codigos, exclusiones = '') => ({
  id, nombre, peso, color, activo: true, palabras: lista(palabras), codigos: lista(codigos), exclusiones: lista(exclusiones),
});

export const VIGILANCIA = {
  // Peso de 0 a 10: cuánto suma la línea en el puntaje. Un proceso puede caer en varias.
  lineas: [
    linea('salud', 'Campañas de salud pública', 10, '#c2255c',
      'campaña, promoción de la salud, prevención, plan de intervenciones colectivas, PIC, salud mental, educación en salud',
      '85101500, 85101600, 85101700, 93131700',
      'medicamentos, insumos, dotación'),
    linea('mayores', 'Centros vida y personas mayores', 5, '#9c36b5',
      'centro vida, centro día, adulto mayor, persona mayor, atención integral',
      '85151600, 93131600, 93141500, 94131600',
      'alimentación, dotación, hogar geriátrico, construcción, obra'),
    linea('residuos', 'Residuos', 5, '#5c7a08',
      'PGIRS, residuos, RESPEL, peligrosos, hospitalarios, escombros, RCD, educación ambiental, reciclaje',
      '76121500, 76121900, 76122200, 77101600, 77101700',
      'suministro de canecas, bolsas'),
    linea('agua', 'Agua y bombas', 5, '#1971c2',
      'planta de tratamiento, PTAP, PTAR, agua potable, acueducto, bomba, motobomba, sistema de bombeo, pozo',
      '40151500, 72101500, 72102900, 72154000, 72154100, 73152100, 77101500, 81101500, 83101500',
      'construcción, obra civil'),
    linea('software', 'Software', 5, '#3b5bdb',
      'software, plataforma, sistema de información, aplicación, inteligencia artificial, desarrollo',
      '43231500, 81111500, 81112200', // los dos últimos: sugerencia por validar
      'licencia, licenciamiento, renovación de licencias, antivirus'),
    linea('capacitacion', 'Capacitación', 5, '#b35c00',
      'capacitación, formación, diplomado, curso, taller, entrenamiento',
      '86101700, 86101800, 86111600'),
    linea('turismo', 'Turismo', 5, '#0b7285',
      'promoción turística, turismo, ruta turística, feria turística, material promocional',
      '80141600, 80141900, 90151800, 93141700',
      'tiquetes, pasajes aéreos'),
    linea('vivo', 'Transmisión en vivo', 5, '#c92a2a',
      'transmisión, streaming, en vivo, virtual, webinar, producción audiovisual',
      '82101600, 83111900',
      'compra de equipos'),
    linea('revistas', 'Revistas científicas', 5, '#495057',
      'revista, indexación, editorial, OJS, publicación científica, ISSN',
      '82111800', // sugerencia por validar
      'suscripción, compra de libros'),
  ],

  // Cuánto aporta cada factor (si no suman 100, se reparten en proporción).
  pesos: { dias: 30, competencia: 25, valor: 25, linea: 20 },
  valorMinimo: 3_000_000, // por debajo se descarta; también es el mínimo de la escala de valor
  valorMaximo: 500_000_000, // desde aquí el factor valor da el máximo
  plazoMaximoDias: 10, // días hábiles para ofertar que dan el máximo
  competenciaMaxima: 10, // con estos interesados u ofertas el factor competencia llega a 0
  plazoCortoDias: 2, // días hábiles entre publicación y cierre
  porCerrarDias: 5, // días hábiles de la vista Por cerrar
  cierranProntoHoras: 48,
  departamentosPreferidos: [], // vacío = todo el país por igual
  bonoDepartamento: 10, // puntos extra (el total nunca pasa de 100)

  // La consulta corre todos los días, antes del aviso.
  consulta: { hora: '05:30', diasAtras: 15 },
  aviso: {
    activo: true,
    hora: '06:30',
    dias: [0, 1, 2, 3, 4, 5, 6], // 0=domingo … 6=sábado
    correos: [],
    responsableTecnico: '',
    destacados: 5,
    whatsapp: true, // segundo canal: conteos y enlace, a los destinos configurados en "alerta"
  },
  // Entre avisos: si datos.gov.co cargó datos, consulta de nuevo y avisa por WhatsApp lo de puntaje alto.
  cadaHora: { activa: false, puntaje: 75, desde: 7, hasta: 19 },
};

export const DEFAULTS = {
  vigilancia: VIGILANCIA,
  // Destinos de WhatsApp: 'meta' = API oficial (plantilla) · 'web' = WhatsApp Web con Baileys (texto libre, grupos)
  alerta: {
    canal: 'meta',
    telefonos: [], // ej. 573001234567 (o 3001234567: se agrega el 57)
    grupos: [], // solo canal 'web': [{ id: '…@g.us', nombre }]
    plantilla: process.env.WHATSAPP_TEMPLATE_NAME || '', // canal 'meta': plantilla aprobada con un parámetro {{1}}
    idioma: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'es',
    maxMensajes: 10, // canal 'meta', revisión de cada hora: mensajes por número
    maxProcesosWeb: 15, // canal 'web', revisión de cada hora: oportunidades en el resumen
  },
};

const numero = (v, min, max, porDefecto) => {
  const n = Number(v);
  return v === '' || v === null || v === undefined || !Number.isFinite(n) ? porDefecto : Math.min(max, Math.max(min, n));
};
const hora = (v, porDefecto) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v || '') ? v : porDefecto);
const textos = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x).trim()).filter(Boolean))];
const correoValido = (c) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(c);

/** Completa y acota la configuración: un valor vacío o mal escrito nunca deja la consulta sin correr. */
export function normalizarVigilancia(v = {}) {
  const d = VIGILANCIA;
  const aviso = { ...d.aviso, ...(v.aviso || {}) };
  const cadaHora = { ...d.cadaHora, ...(v.cadaHora || {}) };
  const pesos = Object.fromEntries(Object.entries(d.pesos).map(([k, x]) => [k, numero(v.pesos?.[k], 0, 100, x)]));
  const valorMinimo = numero(v.valorMinimo, 0, 1e12, d.valorMinimo);
  return {
    lineas: (Array.isArray(v.lineas) ? v.lineas : structuredClone(d.lineas)).map((l, i) => ({
      id: String(l.id || `linea-${i}`),
      nombre: String(l.nombre || 'Sin nombre').trim().slice(0, 80),
      peso: numero(l.peso, 0, 10, 5),
      color: /^#[0-9a-f]{6}$/i.test(l.color || '') ? l.color : '#495057',
      activo: l.activo !== false,
      palabras: textos(l.palabras),
      codigos: textos(l.codigos).map((c) => c.replace(/^V1\.?/i, '').replace(/\D/g, '')).filter((c) => c.length >= 2 && c.length <= 8),
      exclusiones: textos(l.exclusiones),
    })),
    pesos: Object.values(pesos).some((x) => x > 0) ? pesos : { ...d.pesos },
    valorMinimo,
    valorMaximo: Math.max(numero(v.valorMaximo, 1, 1e13, d.valorMaximo), valorMinimo + 1),
    plazoMaximoDias: numero(v.plazoMaximoDias, 1, 60, d.plazoMaximoDias),
    competenciaMaxima: numero(v.competenciaMaxima, 1, 200, d.competenciaMaxima),
    plazoCortoDias: numero(v.plazoCortoDias, 0, 30, d.plazoCortoDias),
    porCerrarDias: numero(v.porCerrarDias, 1, 60, d.porCerrarDias),
    cierranProntoHoras: numero(v.cierranProntoHoras, 1, 240, d.cierranProntoHoras),
    departamentosPreferidos: textos(v.departamentosPreferidos),
    bonoDepartamento: numero(v.bonoDepartamento, 0, 50, d.bonoDepartamento),
    consulta: {
      hora: hora(v.consulta?.hora, d.consulta.hora),
      diasAtras: numero(v.consulta?.diasAtras, 3, 45, d.consulta.diasAtras),
    },
    aviso: {
      activo: Boolean(aviso.activo),
      hora: hora(aviso.hora, d.aviso.hora),
      dias: Array.isArray(aviso.dias) && aviso.dias.length ? [...new Set(aviso.dias.map(Number).filter((x) => x >= 0 && x <= 6))] : [...d.aviso.dias],
      correos: textos(aviso.correos).filter(correoValido),
      responsableTecnico: correoValido(String(aviso.responsableTecnico || '').trim()) ? aviso.responsableTecnico.trim() : '',
      destacados: numero(aviso.destacados, 1, 20, d.aviso.destacados),
      whatsapp: Boolean(aviso.whatsapp),
    },
    cadaHora: {
      activa: Boolean(cadaHora.activa),
      puntaje: numero(cadaHora.puntaje, 0, 100, d.cadaHora.puntaje),
      desde: Math.round(numero(cadaHora.desde, 0, 23, d.cadaHora.desde)),
      hasta: Math.round(numero(cadaHora.hasta, 0, 23, d.cadaHora.hasta)),
    },
  };
}
