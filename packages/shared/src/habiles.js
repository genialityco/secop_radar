// Días hábiles en Colombia (lunes a viernes sin festivos), contados en hora de Bogotá.
const DIA_MS = 86_400_000;
const aTexto = (ms) => new Date(ms).toISOString().slice(0, 10);
const aMs = (dia) => Date.parse(`${dia}T00:00:00Z`);

/** Domingo de Pascua (algoritmo de Butcher). */
function pascua(anio) {
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(anio, Math.floor(n / 31) - 1, (n % 31) + 1);
}

const cache = new Map();
/** Festivos del año como conjunto de "AAAA-MM-DD" (incluye los que la Ley Emiliani pasa al lunes). */
export function festivos(anio) {
  if (cache.has(anio)) return cache.get(anio);
  const dias = new Set(['01-01', '05-01', '07-20', '08-07', '12-08', '12-25'].map((d) => `${anio}-${d}`));
  for (const d of ['01-06', '03-19', '06-29', '08-15', '10-12', '11-01', '11-11']) {
    const ms = aMs(`${anio}-${d}`);
    dias.add(aTexto(ms + ((8 - new Date(ms).getUTCDay()) % 7) * DIA_MS));
  }
  // Jueves y Viernes Santo, Ascensión, Corpus Christi y Sagrado Corazón
  for (const n of [-3, -2, 43, 64, 71]) dias.add(aTexto(pascua(anio) + n * DIA_MS));
  cache.set(anio, dias);
  return dias;
}

/** dia: "AAAA-MM-DD" */
export function esHabil(dia) {
  const semana = new Date(aMs(dia)).getUTCDay();
  return semana !== 0 && semana !== 6 && !festivos(Number(dia.slice(0, 4))).has(dia);
}

/**
 * Días hábiles que hay después de `desde` y hasta `hasta` inclusive ("AAAA-MM-DD").
 * Publicado hoy y cierra mañana = 1. El mismo día = 0. Si `hasta` es anterior, 0.
 */
export function habilesEntre(desde, hasta) {
  let n = 0;
  const fin = Math.min(aMs(hasta), aMs(desde) + 3 * 365 * DIA_MS); // tope por fechas mal digitadas
  for (let ms = aMs(desde) + DIA_MS; ms <= fin; ms += DIA_MS) if (esHabil(aTexto(ms))) n++;
  return n;
}
