// Coincidencia de palabras clave y puntaje de afinidad con Geniality.

/** Minúsculas, sin tildes, ñ → n, espacios normalizados. */
export function plegar(texto = '') {
  return String(texto)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cacheRegex = new Map();
/**
 * Coincidencia por palabra completa, sin importar tildes ni mayúsculas.
 */
function regexPara(palabra) {
  if (cacheRegex.has(palabra)) return cacheRegex.get(palabra);
  const p = plegar(palabra);
  // Admite plural (s/es) pero no otras terminaciones: "convención" no coincide con "convencionales".
  const re = new RegExp(`(^|[^a-z0-9])${escaparRegex(p)}(?:s|es)?(?![a-z0-9])`);
  cacheRegex.set(palabra, re);
  return re;
}

export function contiene(textoPlegado, palabra) {
  return regexPara(palabra).test(textoPlegado);
}

/**
 * Patrón SoQL LIKE (en mayúsculas) tolerante a tildes: las vocales con tilde y la ñ
 * se vuelven comodín "_" para que coincidan con y sin tilde en SECOP.
 * Además "-ción/-sión" escritas sin tilde también se vuelven comodín.
 */
export function patronLike(palabra) {
  let p = palabra.trim().toUpperCase();
  p = p.replace(/[ÁÉÍÓÚÜÑ]/g, '_');
  p = p.replace(/([CS]I)O(N)(?![A-Z])/g, '$1_$2');
  p = p.replace(/'/g, "''");
  return `%${p}%`;
}

/**
 * Evalúa un proceso normalizado contra los perfiles.
 * Devuelve { puntaje, perfiles: [{id, nombre}], palabras: [...], excluidoPor }
 */
export function evaluar(proceso, ajustes) {
  const nombre = plegar(proceso.nombre);
  const texto = `${nombre} ${plegar(proceso.descripcion)}`;

  const excluidoPor = (ajustes.exclusiones || []).find((x) => x && contiene(nombre, x)) || null;

  let puntaje = 0;
  const perfiles = [];
  const palabras = new Set();

  for (const perfil of ajustes.perfiles || []) {
    if (!perfil.activo) continue;
    let puntosPerfil = 0;
    for (const palabra of perfil.palabras || []) {
      if (!palabra) continue;
      if (contiene(texto, palabra)) {
        // Vale el doble si aparece en el nombre del proceso.
        puntosPerfil += contiene(nombre, palabra) ? perfil.peso * 2 : perfil.peso;
        palabras.add(palabra);
      }
    }
    if (puntosPerfil > 0) {
      // Tope por perfil para que una lista larga de sinónimos no infle el puntaje.
      puntaje += Math.min(puntosPerfil, perfil.peso * 4);
      perfiles.push({ id: perfil.id, nombre: perfil.nombre });
    }
  }

  if (perfiles.length) {
    puntaje += ajustes.bonusModalidad?.[proceso.modalidad] || 0;
    // Más de un frente a la vez (ej. evento + plataforma) es buena señal.
    if (perfiles.length > 1) puntaje += 2 * (perfiles.length - 1);
  }

  return { puntaje, perfiles, palabras: [...palabras], excluidoPor };
}
