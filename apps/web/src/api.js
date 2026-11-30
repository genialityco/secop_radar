// Cliente de la API (apps/api). Cada llamada lleva el ID token de Firebase.
import { auth } from './firebase.js';

const BASE = (import.meta.env.VITE_API_URL || 'http://localhost:3100').replace(/\/+$/, '');

export async function api(ruta, opciones = {}) {
  const token = await auth.currentUser?.getIdToken();
  const r = await fetch(`${BASE}${ruta}`, {
    ...opciones,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opciones.headers || {}),
    },
    body: opciones.body ? JSON.stringify(opciones.body) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(datos.error || `Error ${r.status}`), { status: r.status });
  return datos;
}
