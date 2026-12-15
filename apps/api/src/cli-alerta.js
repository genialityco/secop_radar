// Corre la vigilancia una sola vez y termina (cron del sistema, GitHub Actions, etc.).
//   npm run alerta                  → consulta SECOP, guarda y envía el aviso
//   npm run alerta -- --sin-envio   → consulta y guarda, sin enviar
import './env.js';
import { enviarAviso } from './aviso.js';
import { ejecutarConsulta } from './consulta.js';

const enviar = !process.argv.includes('--sin-envio');
let error = null;
try {
  const r = await ejecutarConsulta({ origen: 'cli' });
  console.log(`Revisados: ${r.consultados} · Abiertos: ${r.encontrados} · Nuevos: ${r.nuevos} · Archivados: ${r.archivados}`);
  if (r.error) console.error(`Avisos: ${r.error}`);
  for (const p of r.nuevosProcesos.slice(0, 30)) console.log(`  [${p.puntaje}] ${p.nombre.slice(0, 90)} — ${p.entidad}`);
} catch (e) {
  error = e.message;
  console.error('Error:', error);
}
if (enviar) {
  const a = await enviarAviso({ error });
  console.log(`${a.asunto} · correo ${a.correoOk ? 'enviado' : 'no enviado'}${a.errores.length ? ` · ${a.errores.join(' | ')}` : ''}`);
}
process.exit(error ? 1 : 0); // cierra las conexiones abiertas de Firestore
