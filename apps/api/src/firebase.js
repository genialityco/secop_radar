import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/**
 * La credencial sale de FIREBASE_SERVICE_ACCOUNT (el JSON completo o en base64,
 * para App Platform) o de FIREBASE_SERVICE_ACCOUNT_PATH (ruta local).
 */
export function cargarCuentaDeServicio(env = process.env) {
  const enLinea = env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (enLinea) {
    const json = enLinea.startsWith('{') ? enLinea : Buffer.from(enLinea, 'base64').toString('utf8');
    return JSON.parse(json);
  }
  const ruta = env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  if (ruta) return JSON.parse(readFileSync(path.resolve(ruta), 'utf8'));
  throw new Error('Falta FIREBASE_SERVICE_ACCOUNT o FIREBASE_SERVICE_ACCOUNT_PATH');
}

const cuenta = cargarCuentaDeServicio();
const app = getApps()[0] ?? initializeApp({ credential: cert(cuenta) });

export const db = getFirestore(app);
db.settings({ ignoreUndefinedProperties: true });
export const auth = getAuth(app);
export const proyecto = cuenta.project_id;

// Todas las colecciones del radar llevan este prefijo: el proyecto se comparte con Gen-ON.
export const col = {
  config: db.collection('secop_config'),
  procesos: db.collection('secop_procesos'),
  plazosCortos: db.collection('secop_plazos_cortos'),
  fuera: db.collection('secop_fuera'),
  ejecuciones: db.collection('secop_ejecuciones'),
  envios: db.collection('secop_envios'),
  // Sesión de WhatsApp Web (Baileys): documento "radar" + subcolección "auth" con las credenciales.
  whatsappWeb: db.collection('secop_whatsapp_web'),
};
