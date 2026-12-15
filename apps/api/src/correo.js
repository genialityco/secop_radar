// Correo por Amazon SES (API HTTPS, no SMTP: DigitalOcean bloquea por defecto los puertos
// 25, 465 y 587 en sus Droplets). El SDK reintenta solo las fallas de red y los límites.
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

const OBLIGATORIAS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION', 'AWS_SES_EMAIL_FROM'];
const faltantes = () => OBLIGATORIAS.filter((k) => !process.env[k]?.trim());
export const correoConfigurado = () => faltantes().length === 0;

let cliente;
const ses = () => (cliente ??= new SESv2Client({
  region: process.env.AWS_REGION.trim(),
  credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID.trim(), secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY.trim() },
  maxAttempts: 3,
  requestHandler: { connectionTimeout: 10_000, requestTimeout: 30_000, throwOnRequestTimeout: true },
}));

/** "alert@dominio.co" → "Radar SECOP <alert@dominio.co>"; si ya trae nombre, se respeta. */
const remitente = () => {
  const de = process.env.AWS_SES_EMAIL_FROM.trim();
  return de.includes('<') ? de : `Radar SECOP <${de}>`;
};
const contenido = (Data) => ({ Data, Charset: 'UTF-8' });

/** Envía un correo. Devuelve el id del envío en SES o lanza un error legible. */
export async function enviarCorreo({ para, asunto, html, texto }) {
  const faltan = faltantes();
  if (faltan.length) throw new Error(`El correo no está configurado en este servidor (falta ${faltan.join(', ')})`);
  if (!para.length) throw new Error('No hay destinatarios de correo configurados');
  try {
    const r = await ses().send(new SendEmailCommand({
      FromEmailAddress: remitente(),
      Destination: { ToAddresses: para },
      ConfigurationSetName: process.env.AWS_SES_CONFIGURATION_SET?.trim() || undefined,
      Content: { Simple: { Subject: contenido(asunto), Body: { Html: contenido(html), Text: contenido(texto) } } },
    }));
    return r.MessageId || null;
  } catch (e) {
    throw new Error(`Amazon SES no aceptó el correo: ${e.message || e.name}`);
  }
}
