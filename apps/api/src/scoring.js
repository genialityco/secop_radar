// Comparación de palabras clave sin importar tildes, mayúsculas ni plurales.

/** Minúsculas, sin tildes, ñ → n, espacios normalizados. */
export function plegar(texto = '') {
  return String(texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cacheRegex = new Map();
/**
 * Palabra o frase completa; cada palabra admite plural (s/es): "persona mayor" coincide con
 * "personas mayores", pero "convención" no coincide con "convencionales".
 */
function regexPara(palabra) {
  if (!cacheRegex.has(palabra)) {
    const cuerpo = plegar(palabra).split(' ').map((p) => `${escaparRegex(p)}(?:s|es)?`).join(' ');
    cacheRegex.set(palabra, new RegExp(`(^|[^a-z0-9])${cuerpo}(?![a-z0-9])`));
  }
  return cacheRegex.get(palabra);
}

export function contiene(textoPlegado, palabra) {
  return Boolean(plegar(palabra)) && regexPara(palabra).test(textoPlegado);
}

/**
 * Patrón SoQL LIKE (en mayúsculas) tolerante a tildes: las vocales con tilde y la ñ
 * se vuelven comodín "_" para que coincidan con y sin tilde en SECOP.
 * Además "-ción/-sión" escritas sin tilde también se vuelven comodín, y los espacios
 * admiten plurales en medio de la frase (el filtro fino lo hace `contiene`).
 */
export function patronLike(palabra) {
  let p = palabra.trim().toUpperCase();
  p = p.replace(/[ÁÉÍÓÚÜÑ]/g, '_');
  p = p.replace(/([CS]I)O(N)(?![A-Z])/g, '$1_$2');
  p = p.replace(/'/g, "''").replace(/\s+/g, '%');
  return `%${p}%`;
}
