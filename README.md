# Radar SECOP · Geniality

Consulta todos los días los **datos abiertos de SECOP II** (datos.gov.co), clasifica cada proceso en las líneas de negocio de la empresa, le pone un puntaje de 0 a 100 y lo muestra en un tablero para hacerle seguimiento. A las 6:30 a. m. envía un **correo** con lo nuevo y, como segundo canal, un resumen corto por **WhatsApp**. Todo queda guardado en Firestore. No depende de ningún otro backend.

Cumple la primera versión de la especificación *Vigilancia diaria de SECOP*. Quedan para la segunda: vistas Por línea, Plazos cortos e Historial, SECOP I, informe mensual y preferencias por persona.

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
      scoring.js     coincidencia de palabras completas (sin importar tildes ni plurales)
      defaults.js    líneas, pesos y umbrales iniciales; valida la configuración
      vigilancia.js  reglas: unir fases, clasificar, filtrar, puntuar y detectar cambios
      consulta.js    consulta diaria: trae, clasifica, filtra y guarda (no avisa)
      aviso.js       arma y envía el aviso diario y las alertas técnicas
      correo.js      envío de correo por Amazon SES
      alertas.js     programación (node-cron), reintentos y turnos
      notificar.js   mensajes de WhatsApp por el canal elegido
      whatsapp/
        meta.js        API oficial (Cloud API, graph.facebook.com): plantillas
        web.js         WhatsApp Web con Baileys: QR/código, reconexión, grupos, texto libre
        auth-state.js  credenciales de Baileys guardadas en Firestore
      metricas.js    métricas desde Firestore
      cli-alerta.js  `npm run alerta` (con `-- --sin-envio` solo consulta)
    test/            `npm test`, con un Firestore en memoria
  web/        frontend Vite (HTML + JS) → Netlify
packages/
  shared/     constantes y utilidades comunes (estados, departamentos, fechas, festivos y días hábiles, formato de pesos)
.do/app.yaml  especificación de App Platform
netlify.toml  build del frontend
```

## Datos (Firestore)

Se usa el **mismo proyecto de Firebase que Gen-ON** (`gen-on-f897a`): la misma cuenta de servicio y los mismos usuarios. Todo lo del radar va en colecciones con prefijo `secop_`:

| Colección | Contenido |
|---|---|
| `secop_config/ajustes` | Configuración. Lo actual está en `vigilancia` (líneas, pesos, umbrales, horas, destinatarios) y `alerta` (WhatsApp) |
| `secop_config/turno_*` | Evitan que dos instancias ejecuten la misma tarea durante un despliegue |
| `secop_procesos/{id SECOP}` | Proceso del tablero: datos de SECOP, líneas, cambios por adendas, estado interno, motivo de descarte, responsable, notas e `historial` de cambios de estado (quién y cuándo) |
| `secop_plazos_cortos` | Registro de procesos con plazo corto (entidad, NIT, días que dio, valor), hayan cerrado o no |
| `secop_fuera` | Lo que tocó alguna línea pero no pasó los filtros, por día de publicación y con el motivo |
| `secop_ejecuciones` | Cada consulta: origen, revisados, nuevos, por línea y por modalidad, valor, errores |
| `secop_envios` | Cada correo o mensaje de WhatsApp: canal, destino, proceso, plantilla, `messageId`, ok o error |
| `secop_whatsapp_web/radar` | Sesión de WhatsApp Web: número vinculado y, en la subcolección `auth`, sus credenciales. Son sensibles: quien las tenga puede escribir como ese número |

Todo pasa por la API con firebase-admin. **No despliegue reglas ni índices de Firestore desde este repo:** son únicos por proyecto y sobrescribirían los de Gen-ON. Las reglas de Gen-ON ya niegan el acceso desde el navegador a lo que no es suyo, y las consultas del radar están hechas para no necesitar índices compuestos.

## Desarrollo local

Requiere Node 20 o superior (`npm test` necesita 22.15 o superior).

```bash
npm install
# apps/api/.env  ← copia de apps/api/.env.example (la ruta a la llave de Firebase ya apunta a la raíz)
# apps/web/.env  ← copia de apps/web/.env.example con la config web de Firebase (la misma de Gen-ON)
npm run dev:api     # http://localhost:3100
npm run dev:web     # http://localhost:5173
npm test            # no toca Firestore ni envía nada
```

Se entra con un usuario de Firebase que tenga rol `superadmin` o `staff` (los mismos de Gen-ON), o con un correo incluido en `ALLOWED_EMAILS`.

**Local y producción comparten la base.** Por eso en local van `ALERTA_PROGRAMADA=false`, `WHATSAPP_WEB_ENABLED=false` y sin credenciales de Meta: un backend local no programa nada. Si tiene credenciales de SES, solo envía correo cuando alguien lo pide (*Enviarme una prueba por correo* o `npm run alerta`). Si pulsa "Revisar SECOP ahora" en local, sí guarda en Firestore.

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
   - `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY`: usuario de IAM con permiso `ses:SendEmail`. La región, el remitente y el conjunto de configuración de SES no son secretos y ya están en el archivo.
   - `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_ACCESS_TOKEN`, si va a usar la API oficial. Use un token permanente de usuario del sistema.
4. Cuando tenga la URL de Netlify, póngala en `WEB_ORIGINS` y `WEB_URL`. Los enlaces del correo salen de `WEB_URL`.
5. En la app, en **Configuración**, escriba los correos que reciben el aviso y el del responsable técnico. Con *Enviarme una prueba por correo* confirma que el envío funciona.

La app corre con **una sola instancia**, porque las tareas programadas y la sesión de WhatsApp Web viven en ese proceso. Las horas y los días se leen de Firestore y se reprograman solos cuando alguien los cambia en Configuración. Al desplegar, la instancia vieja cierra su sesión de WhatsApp y la nueva se reconecta sola desde Firestore.

### Frontend en Netlify

1. *Add new site* → el repositorio. `netlify.toml` ya define el build (`npm run build -w @secop/web`, publica `apps/web/dist`).
2. En *Site configuration → Environment variables*:
   - `VITE_API_URL`: la URL de App Platform, por ejemplo `https://radar-secop-xxxxx.ondigitalocean.app`.
   - `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID` y `VITE_FIREBASE_APP_ID`: los mismos de Gen-ON.
3. En Firebase Console → *Authentication → Settings → Authorized domains*, agregue el dominio de Netlify. Si la API key web tiene restricción por dominio en Google Cloud, agregue también ese dominio allí.

## Cómo funciona

### Consulta diaria (5:30 a. m.)

1. Lee de `p6dx-8zbt` lo publicado en los últimos 15 días y todo lo que aún no ha cerrado.
2. **Clasifica** por código UNSPSC o por palabra clave. Un proceso puede caer en varias líneas, y cada línea tiene palabras que la descartan.
3. **Une las fases.** SECOP publica una fila por fase (`CO1.REQ…`) del mismo proceso; se juntan por portafolio (`CO1.BDOS…`) para no repetirlo ni darlo por cerrado cuando solo terminó la fase anterior.
4. **Filtra:** valor base desde $3.000.000, abierto y con cierre futuro. Lo demás queda en la pestaña *Fuera de filtros* con su motivo, y desde ahí se puede traer al tablero.
5. **Actualiza** lo ya guardado. Si una adenda cambia el cierre o el valor, la ficha lo marca, sin avisarlo como nuevo.
6. **Archiva como vencido** lo que seguía en *Nuevo* y ya no cumple. Lo que el equipo movió de estado no se archiva.

Un proceso **sin fecha de cierre** no recibe ofertas por la plataforma (contratación directa y la mayoría de régimen especial), así que queda fuera de filtros.

### Puntaje (0 a 100)

| Factor | Puntos | Máximo | Cero |
|---|---|---|---|
| Días hábiles para ofertar | 30 | 10 o más | cierra hoy |
| Competencia (interesados u ofertas) | 25 | ninguno | 10 o más |
| Valor, en escala logarítmica | 25 | $500 millones o más | $3 millones |
| Peso de la línea | 20 | peso 10 | peso 0 |

Se calcula al mostrarlo, así que siempre está al día. Al pasar sobre el puntaje se ve cuánto aportó cada factor. **Plazo corto** es cuando la entidad dio 2 días hábiles o menos entre publicación y cierre, contando los festivos de Colombia.

Líneas, palabras, códigos, pesos, umbrales, horas y destinatarios se cambian en **Configuración**, sin tocar código.

### Aviso (6:30 a. m.)

Sale por correo todos los días, también si no hubo nada nuevo o si la consulta falló. Si el correo falla, lo nuevo se incluye en el siguiente. El responsable técnico recibe una alerta aparte cuando falla la consulta (la de la madrugada se intenta tres veces). Si el servidor estaba caído a las 6:30, el aviso sale al volver, hasta tres horas después. La alerta por fallas del correo usa el mismo servicio de correo: si es Amazon SES lo que falla, tampoco llega; queda en los registros del servidor y el mensaje de WhatsApp dice que el correo no salió.

Opcional, apagado al inicio: **revisión cada hora**. Solo consulta si datos.gov.co cargó datos, y avisa por WhatsApp lo nuevo con puntaje de 75 o más.

## WhatsApp

Es el segundo canal: el aviso diario manda solo los conteos y el enlace al tablero. Los mensajes con detalle de cada proceso son los de la revisión cada hora. El canal se elige en **Configuración → WhatsApp**.

### API oficial de Meta (Cloud API)

La API llama directamente a `graph.facebook.com/{versión}/{WHATSAPP_PHONE_NUMBER_ID}/messages`. Hace falta una plantilla **aprobada** con un solo parámetro en el cuerpo. Por ejemplo, con categoría *Utilidad*, idioma `es` y el nombre `radar_secop_nueva_info`:

> Hola, apareció esta nueva información en el Radar SECOP: {{1}}

En la revisión cada hora, cada oportunidad llega como un mensaje, con `{{1}}` = *nombre · entidad (departamento) · modalidad · valor · cierre · puntaje · enlace a SECOP*, todo en una línea, porque Meta no admite saltos de línea en los parámetros. Llegan hasta 10 mensajes por número (configurable) y, si sobran, uno final con cuántos quedan en el tablero. Solo llega a números, no a grupos, y cada mensaje tiene costo en Meta.

### WhatsApp Web (Baileys)

Usa la librería [Baileys](https://github.com/WhiskeySockets/Baileys), con la misma implementación de GEN-Tasks. Un número se vincula desde **Configuración → WhatsApp → Vincular con QR**, o con un código de 8 caracteres en *Dispositivos vinculados → Vincular con el número de teléfono*. La sesión se guarda en Firestore y se reconecta sola al reiniciar.

- Envía texto con formato a números y a **grupos**. Los grupos se eligen con *Cargar grupos del número*, y solo aparecen aquellos de los que el número vinculado es miembro.
- No necesita plantillas ni tiene costo por mensaje.
- Es una conexión **no oficial**: use un número dedicado, porque WhatsApp puede bloquear números que se comportan como robots. El radar pausa 2,5 s entre mensajes.
- Solo funciona en la instancia con `WHATSAPP_WEB_ENABLED=true` (producción). Por eso `npm run alerta` (CLI) no puede enviar por este canal; con este canal, use el aviso programado.

## Procesos ya adjudicados

En los datos abiertos muchos procesos siguen como "Publicado" aunque la entidad ya los adjudicó. En *Buscar* (con *Solo procesos abiertos*) y en lo que el equipo tiene en curso y ya cerró, el radar cruza el portafolio con:

1. Las demás filas del mismo proceso en *SECOP II - Procesos*: adjudicado, seleccionado, cancelado o suspendido.
2. Los archivos que subió la entidad en *SECOP II - Archivos Descarga* (`dmgg-8hin`, 2026): resolución de adjudicación, aceptación de oferta, contrato, acta de inicio… Se ignoran minutas, anexos, formatos, pliegos y estudios previos.

El dataset de archivos es uno por año: en 2027 agregue el nuevo en `SECOP_ARCHIVOS_DATASETS`, separado por coma.

## Limitaciones

- **Los datos abiertos llegan con retraso**, a veces de varios días hábiles, y ajustar la hora de la consulta no lo arregla. Un proceso de plazo muy corto puede aparecer cuando ya cerró: queda en el registro de plazos cortos y el aviso dice cuántos hubo. El tablero y el correo advierten cuando los datos van atrasados. Para esos casos revise también SECOP II.
- La fecha de cierre solo viene en una parte de los procesos, y los pliegos no se pueden descargar por la API porque SECOP pide captcha.
