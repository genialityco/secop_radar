// Exige un ID token de Firebase (Authorization: Bearer …). Pueden entrar los usuarios
// con rol global superadmin o staff (los mismos de Gen-ON) y los correos de ALLOWED_EMAILS.
import { auth } from './firebase.js';

const ROLES = ['superadmin', 'staff'];
const REVISION_REVOCACION_MS = 60_000;
const revisado = new Map();

const correosPermitidos = () => (process.env.ALLOWED_EMAILS || '')
  .split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);

export async function requiereSesion(req, res, next) {
  const cabecera = req.headers.authorization || '';
  const token = cabecera.startsWith('Bearer ') ? cabecera.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Falta el token de sesión' });

  let t;
  try {
    t = await auth.verifyIdToken(token);
    // Una cuenta desactivada pierde la sesión: se consulta a Firebase a lo más una vez por minuto.
    if (Date.now() - (revisado.get(t.uid) ?? 0) > REVISION_REVOCACION_MS) {
      await auth.verifyIdToken(token, true);
      revisado.set(t.uid, Date.now());
    }
  } catch {
    return res.status(401).json({ error: 'Sesión inválida o vencida' });
  }

  const email = (t.email || '').toLowerCase();
  if (!ROLES.includes(t.role) && !correosPermitidos().includes(email)) {
    return res.status(403).json({ error: 'Su usuario no tiene acceso al Radar SECOP' });
  }
  req.usuario = { uid: t.uid, email: t.email || null, nombre: t.name || null, rol: t.role || null };
  next();
}
