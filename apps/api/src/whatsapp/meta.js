// WhatsApp Cloud API (oficial de Meta), llamado directamente a graph.facebook.com.
// Sustituye a /api/send-template de wa-multi-session-backend.
//
// Variables: WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_API_VERSION (v22.0).

const version = () => process.env.WHATSAPP_API_VERSION || 'v22.0';

export const metaConfigurado = () => Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID && process.env.WHATSAPP_ACCESS_TOKEN);

/**
 * Los parámetros {{n}} de una plantilla no admiten saltos de línea, tabulaciones ni
 * más de 4 espacios seguidos (error 132018) y el cuerpo completo no puede pasar de
 * 1024 caracteres. Todo queda en una línea y recortado.
 */
export function parametroSeguro(texto, max = 900) {
  const limpio = String(texto).replace(/[\r\n\t]+/g, ' · ').replace(/\s{2,}/g, ' ').trim();
  return limpio.length > max ? `${limpio.slice(0, max - 1)}…` : limpio;
}

/**
 * Envía una plantilla aprobada con parámetros de cuerpo. Devuelve el wamid.
 * `to`: solo dígitos con indicativo.
 */
export async function enviarPlantilla({ to, plantilla, idioma = 'es', parametros = [] }) {
  if (!metaConfigurado()) throw new Error('Faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_ACCESS_TOKEN en el servidor');
  const url = `https://graph.facebook.com/${version()}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: plantilla,
        language: { code: idioma },
        components: parametros.length
          ? [{ type: 'body', parameters: parametros.map((p) => ({ type: 'text', text: parametroSeguro(p) })) }]
          : [],
      },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = datos.error || {};
    throw new Error(`Meta ${r.status}${e.code ? ` (código ${e.code})` : ''}: ${e.error_data?.details || e.message || 'error desconocido'}`);
  }
  return datos.messages?.[0]?.id || null;
}
