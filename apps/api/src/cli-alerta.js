// Ejecuta la alerta una sola vez y termina (cron del sistema, GitHub Actions, etc.).
//   npm run alerta                  → busca, guarda y envía por WhatsApp
//   npm run alerta -- --sin-envio   → busca y guarda, sin enviar
//   npm run alerta -- --cada-hora   → revisión de cada hora: solo lo nuevo con puntaje alto
import './env.js';
import { ejecutarAlerta } from './alertas.js';

const enviar = !process.argv.includes('--sin-envio');
const horaria = process.argv.includes('--cada-hora');
try {
  const r = await ejecutarAlerta({ origen: horaria ? 'cli cada hora' : 'cli', enviar, horaria });
  console.log(`Relevantes: ${r.encontrados} · Nuevos: ${r.nuevos} · Por cerrar: ${r.porCerrar} · ${r.enviado || 'Sin envío'}`);
  if (r.error) console.error(`Avisos: ${r.error}`);
  for (const p of r.nuevosProcesos.slice(0, 30)) console.log(`  [${p.puntaje}] ${p.nombre.slice(0, 90)} — ${p.entidad}`);
  process.exit(0); // cierra las conexiones abiertas de Firestore
} catch (e) {
  console.error('Error:', e.message);
  process.exit(1);
}
