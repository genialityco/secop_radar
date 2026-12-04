// Constantes y utilidades que comparten la API y el frontend.

export const ESTADOS_INTERNOS = [
  'nuevo', 'interesante', 'cotizando', 'ofertado', 'ganado', 'perdido', 'descartado', 'vencido',
];

export const ETIQUETA_ESTADO = {
  nuevo: 'Nuevo',
  interesante: 'Interesante',
  cotizando: 'Cotizando',
  ofertado: 'Ofertado',
  ganado: 'Ganado',
  perdido: 'Perdido',
  descartado: 'Descartado',
  // Lo archiva el sistema: estaba en la Bandeja sin revisar y ya cerró o se adjudicó.
  vencido: 'Vencido (archivado)',
};

/** Estados que cuentan como "en seguimiento" (ni nuevos ni descartados). */
export const ESTADOS_SEGUIMIENTO = ['interesante', 'cotizando', 'ofertado', 'ganado', 'perdido'];

export const MODALIDADES = [
  'Mínima cuantía',
  'Contratación régimen especial',
  'Contratación régimen especial (con ofertas)',
  'Solicitud de información a los Proveedores',
  'Selección Abreviada de Menor Cuantía',
  'Seleccion Abreviada Menor Cuantia Sin Manifestacion Interes',
  'Selección abreviada subasta inversa',
  'Concurso de méritos abierto',
  'Licitación pública',
  'Contratación Directa (con ofertas)',
  'Contratación directa',
];

// Tal como vienen escritos en el dataset de SECOP II.
export const DEPARTAMENTOS = [
  'Amazonas', 'Antioquia', 'Arauca', 'Atlántico', 'Distrito Capital de Bogotá', 'Bolívar', 'Boyacá', 'Caldas',
  'Caquetá', 'Casanare', 'Cauca', 'Cesar', 'Chocó', 'Córdoba', 'Cundinamarca', 'Guainía', 'Guaviare', 'Huila',
  'La Guajira', 'Magdalena', 'Meta', 'Nariño', 'Norte de Santander', 'Putumayo', 'Quindío', 'Risaralda',
  'San Andrés, Providencia y Santa Catalina', 'Santander', 'Sucre', 'Tolima', 'Valle del Cauca', 'Vaupés', 'Vichada',
];

export const pesos = (v) => {
  if (!v) return 'Sin valor / sondeo';
  if (v >= 1e9) return `$${(v / 1e9).toLocaleString('es-CO', { maximumFractionDigits: 2 })} mil M`;
  if (v >= 1e6) return `$${(v / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 })} M`;
  return `$${Math.round(v).toLocaleString('es-CO')}`;
};

// ---------- Enlace al proceso en SECOP II ----------
// datos.gov.co carga los procesos recién publicados con la página de inicio de sesión
// (…/STS/Users/Login/Index) en "urlproceso" y el enlace real (…?noticeUID=CO1.NTC…)
// llega en una carga posterior. Mientras tanto se usa el buscador público de procesos.
export const BUSCADOR_SECOP = 'https://community.secop.gov.co/Public/Tendering/ContractNoticeManagement/Index?currentLanguage=es-CO&Page=login&Country=CO&SkinName=CCE';

/** El enlace si lleva al aviso del proceso; '' si es la página de inicio de sesión u otra. */
export const enlaceDirectoSecop = (url) => (/[?&]noticeUID=/i.test(url || '') ? url : '');

/** Enlace del proceso, o el buscador público de SECOP si aún no lo hay. */
export const enlaceSecop = (p) => enlaceDirectoSecop(p?.url) || BUSCADOR_SECOP;

const conZona = (iso) => /(Z|[+-]\d\d:\d\d)$/.test(iso);

/** Fechas de cierre del dataset: vienen sin zona horaria y están en hora de Colombia. */
export const fechaColombia = (iso) => (iso ? new Date(conZona(iso) ? iso : `${iso}-05:00`) : null);

/** Fecha de publicación del dataset: viene sin zona horaria y está en UTC. */
export const fechaUtc = (iso) => (iso ? new Date(conZona(iso) ? iso : `${iso}Z`) : null);

/** "vie, 27 de nov, 3:00 p. m." en hora de Colombia. */
export function fechaCorta(fecha, { conHora = true } = {}) {
  if (!fecha) return '—';
  const d = fecha instanceof Date ? fecha : new Date(fecha);
  return d.toLocaleString('es-CO', {
    timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short',
    ...(conHora ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
}

/**
 * Teléfono en el formato de WhatsApp (solo dígitos, con indicativo, sin "+").
 * - Celular colombiano de 10 dígitos que empieza por 3: se antepone 57.
 * - México: WhatsApp exige un "1" entre el 52 y el número nacional.
 * Devuelve null si no es utilizable.
 */
export function normalizarTelefono(telefono) {
  if (!telefono) return null;
  let n = String(telefono).replace(/\D/g, '').replace(/^0+/, '');
  if (n.length === 10 && n.startsWith('3')) n = `57${n}`;
  else if (n.length === 12 && n.startsWith('52')) n = `521${n.slice(2)}`;
  return n.length >= 10 && n.length <= 15 ? n : null;
}

/** "2026-11-27" según la hora de Colombia. */
export const diaColombia = (fecha) => new Date(fecha).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
