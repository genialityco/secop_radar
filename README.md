# Radar SECOP · Geniality

Revisa todos los días los **datos abiertos de SECOP II** (datos.gov.co), puntúa cada proceso según su afinidad con lo que hace Geniality (eventos, bienestar y cierre de año, plataformas y e-learning, tótems e IA, contenido digital y museografía) y avisa por **WhatsApp**, con la API oficial de Meta o con un número vinculado por WhatsApp Web (Baileys), que también puede escribir a grupos. No depende de ningún otro backend. Todo queda guardado en Firestore: bandeja, seguimiento con historial, ejecuciones y mensajes enviados, que alimentan las métricas.

## Estructura

Monorepo con npm workspaces, igual que Gen-ON:

```
apps/
  api/        API Node + Express → DigitalOcean App Platform (Dockerfile)
    src/
      main.js        rutas HTTP (/health pública; /api/* con sesión de Firebase)
      auth.js        verifica el ID token: rol superadmin/staff o correo en ALLOWED_EMAILS
      firebase.js    firebase-admin y colecciones secop_*
      store.js       persistencia en Firestore
      secop.js       cliente de datos.gov.co (SoQL)
      scoring.js     coincidencia de palabras (sin importar tildes) y puntaje
      alertas.js     revisión diaria + programación (node-cron)
      notificar.js   arma los mensajes y los envía por el canal elegido
      whatsapp/
        meta.js        API oficial (Cloud API, graph.facebook.com): plantillas
        web.js         WhatsApp Web con Baileys: QR/código, reconexión, grupos, texto libre
        auth-state.js  credenciales de Baileys guardadas en Firestore
      metricas.js    métricas desde Firestore
      cli-alerta.js  `npm run alerta`
  web/        frontend Vite (HTML + JS) → Netlify
packages/
  shared/     constantes y utilidades comunes (estados, departamentos, fechas, formato de pesos)
.do/app.yaml  especificación de App Platform
netlify.toml  build del frontend
```

## Datos (Firestore)

Se usa el **mismo proyecto de Firebase que Gen-ON** (`gen-on-f897a`): la misma cuenta de servicio y los mismos usuarios. Todo lo del radar va en colecciones con prefijo `secop_`:

| Colección | Contenido |
|---|---|
| `secop_config/ajustes` | Perfiles, exclusiones, modalidades, configuración de la alerta |
| `secop_config/turno_alerta` | Evita que dos instancias ejecuten la misma alerta durante un despliegue |
| `secop_procesos/{id SECOP}` | Proceso detectado o seguido: datos de SECOP, puntaje, estado interno, responsable, notas e `historial` de cambios de estado (quién y cuándo) |
| `secop_ejecuciones` | Cada revisión: origen, encontrados, nuevos, mensajes, nuevos por perfil y por modalidad, valor, avisos |
| `secop_envios` | Cada mensaje de WhatsApp: canal, destino (número o grupo), proceso, plantilla, `messageId`, ok o error |
| `secop_whatsapp_web/radar` | Sesión de WhatsApp Web: número vinculado y, en la subcolección `auth`, sus credenciales. Son sensibles: quien las tenga puede escribir como ese número |

Todo pasa por la API con firebase-admin. **No despliegue reglas ni índices de Firestore desde este repo:** son únicos por proyecto y sobrescribirían los de Gen-ON. Las reglas de Gen-ON ya niegan el acceso desde el navegador a lo que no es suyo, y las consultas del radar están hechas para no necesitar índices compuestos.

## Desarrollo local

Requiere Node 20 o superior.

```bash
npm install
# apps/api/.env  ← copia de apps/api/.env.example (la ruta a la llave de Firebase ya apunta a la raíz)
# apps/web/.env  ← copia de apps/web/.env.example con la config web de Firebase (la misma de Gen-ON)
npm run dev:api     # http://localhost:3100
npm run dev:web     # http://localhost:5173
```

Se entra con un usuario de Firebase que tenga rol `superadmin` o `staff` (los mismos de Gen-ON), o con un correo incluido en `ALLOWED_EMAILS`.

**Local y producción comparten la base.** Por eso en local van `ALERTA_PROGRAMADA=false`, `WHATSAPP_WEB_ENABLED=false` y sin credenciales de Meta: un backend local no programa alertas ni envía WhatsApp. Si pulsa "Revisar SECOP ahora" en local, sí guarda en Firestore.

Nunca active `WHATSAPP_WEB_ENABLED=true` en local mientras producción está corriendo. Las dos instancias abrirían la misma sesión de WhatsApp y una de ellas quedaría desconectada.

## Despliegue

### API en DigitalOcean App Platform

1. Suba el repo a GitHub y en `.do/app.yaml` confirme que `repo:` apunte al repositorio real (`genialityco/secop_radar`).
2. En App Platform: *Create App* → el repositorio → *Settings → App Spec* → pegue `.do/app.yaml`.
3. Cargue los secretos:
   - `FIREBASE_SERVICE_ACCOUNT`: el JSON de la llave en base64. En PowerShell:
     ```powershell
     [Convert]::ToBase64String([IO.File]::ReadAllBytes("gen-on-f897a-firebase-adminsdk-fbsvc-d5456655da.json")) | Set-Clipboard
     ```
   - `SOCRATA_APP_TOKEN` (opcional): se crea gratis en https://www.datos.gov.co/profile/edit/developer_settings.
   - `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_ACCESS_TOKEN`, si va a usar la API oficial. Use un token permanente de usuario del sistema.
4. Cuando tenga la URL de Netlify, póngala en `WEB_ORIGINS` y `WEB_URL`.

La app corre con **una sola instancia**, porque la alerta programada y la sesión de WhatsApp Web viven en ese proceso. La hora y los días se leen de Firestore y se reprograman solos cuando alguien los cambia en Configuración. Al desplegar, la instancia vieja cierra su sesión de WhatsApp y la nueva se reconecta sola desde Firestore.

### Frontend en Netlify

1. *Add new site* → el repositorio. `netlify.toml` ya define el build (`npm run build -w @secop/web`, publica `apps/web/dist`).
2. En *Site configuration → Environment variables*:
   - `VITE_API_URL`: la URL de App Platform, por ejemplo `https://radar-secop-xxxxx.ondigitalocean.app`.
   - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID` y `VITE_FIREBASE_APP_ID`: los mismos de Gen-ON.
3. En Firebase Console → *Authentication → Settings → Authorized domains*, agregue el dominio de Netlify. Si la API key web tiene restricción por dominio en Google Cloud, agregue también ese dominio allí.

## WhatsApp

El canal se elige en **Configuración → WhatsApp**. En los dos casos, primero van los procesos en seguimiento que cierran en menos de 48 horas y luego los nuevos de mayor puntaje. Los procesos que ya cerraron no se envían, pero siguen en la Bandeja.

### API oficial de Meta (Cloud API)

La API llama directamente a `graph.facebook.com/{versión}/{WHATSAPP_PHONE_NUMBER_ID}/messages`. Hace falta una plantilla **aprobada** con un solo parámetro en el cuerpo. Por ejemplo, con categoría *Utilidad*, idioma `es` y el nombre `radar_secop_nueva_info`:

> Hola, apareció esta nueva información en el Radar SECOP: {{1}}

Cada oportunidad llega como un mensaje, con `{{1}}` = *nombre · entidad (departamento) · modalidad · valor · cierre · puntaje · enlace a SECOP*, todo en una línea, porque Meta no admite saltos de línea en los parámetros. Llegan hasta 10 mensajes por número (configurable) y, si sobran, uno final con cuántos quedan en la Bandeja. Solo llega a números, no a grupos, y cada mensaje tiene costo en Meta.

### WhatsApp Web (Baileys)

Usa la librería [Baileys](https://github.com/WhiskeySockets/Baileys), con la misma implementación de GEN-Tasks. Un número se vincula desde **Configuración → WhatsApp → Vincular con QR**, o con un código de 8 caracteres en *Dispositivos vinculados → Vincular con el número de teléfono*. La sesión se guarda en Firestore y se reconecta sola al reiniciar.

- Envía un **resumen con formato** (negritas y una oportunidad por bloque) a números y a **grupos**. Los grupos se eligen con *Cargar grupos del número*, y solo aparecen aquellos de los que el número vinculado es miembro.
- No necesita plantillas ni tiene costo por mensaje.
- Es una conexión **no oficial**: use un número dedicado, porque WhatsApp puede bloquear números que se comportan como robots. El radar pausa 2,5 s entre mensajes.
- Solo funciona en la instancia con `WHATSAPP_WEB_ENABLED=true` (producción). Por eso `npm run alerta` (CLI) no puede enviar por este canal; con este canal, use la alerta programada o "Revisar SECOP ahora".

## Puntaje

Cada palabra encontrada suma el peso de su perfil (el doble si aparece en el nombre del proceso, con un tope por perfil). Hay puntos extra por modalidad (mínima cuantía +3, régimen especial con ofertas +2, régimen especial y sondeos +1) y por encajar en más de un perfil a la vez. La alerta solo avisa de los procesos con un puntaje igual o mayor al mínimo configurado (6 por defecto).

## Procesos ya adjudicados

En los datos abiertos muchos procesos siguen como "Publicado" aunque la entidad ya los adjudicó. Por eso, antes de mostrar o avisar un proceso, el radar cruza su portafolio (`CO1.BDOS…`) con:

1. Las demás filas del mismo proceso en *SECOP II - Procesos*: `adjudicado = Si`, o estado Seleccionado, Evaluación, Cancelado o Suspendido.
2. Los archivos que subió la entidad en *SECOP II - Archivos Descarga* (`dmgg-8hin`, 2026): resolución de adjudicación, aceptación de oferta, contrato, acta de inicio, registro presupuestal, informe de evaluación, acta de cierre… Se ignoran minutas, anexos, formatos, pliegos y estudios previos.

Con *Solo procesos abiertos* (Buscar) y en la alerta, esos procesos no aparecen. Lo que ya estaba en la Bandeja o en seguimiento se vuelve a verificar en cada revisión: se marca con el motivo y los documentos, se oculta de la Bandeja y no recibe recordatorio de cierre.

**Archivo automático.** En cada revisión, lo que sigue en la Bandeja sin revisar y ya no está disponible pasa al estado **Vencido (archivado)**, con el motivo en el historial: ya adjudicado, en evaluación, cancelado o suspendido, o con la fecha de cierre ya pasada. Si no trae fecha de cierre, se archiva cuando lleva más de 30 días publicado. No se borra: cuenta en las métricas, evita que se vuelva a avisar como nuevo y se puede consultar o recuperar en *Seguimiento → Vencido (archivado)*. Lo que el equipo ya movió a seguimiento no se archiva.

El dataset de archivos es uno por año: en 2027 agregue el nuevo en `SECOP_ARCHIVOS_DATASETS`, separado por coma. Se detecta por el nombre del archivo: si la entidad lo sube con un nombre genérico, no se ve hasta que SECOP cambie el estado.

## Limitaciones

- **Los datos abiertos llegan con retraso:** el dataset `p6dx-8zbt` suele ir entre 1 y 3 días detrás de SECOP II. En mínima cuantía el plazo para ofertar puede ser de un día hábil. El radar prioriza la revisión diaria en SECOP II, pero no la reemplaza.
- La fecha de cierre solo viene en una parte de los procesos, y los pliegos no se pueden descargar por la API porque SECOP pide captcha.
