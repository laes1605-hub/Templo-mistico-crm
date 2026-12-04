## Build 2026-12-04: los chats se ponen al día tras días cerrada + sincronización 24/7

**Qué se pidió:** «cuando dejo de abrir la app unos 2 días, no me vuelve a
actualizar las conversaciones con clientes ni nada; la idea es que se esté
actualizando en tiempo real».

**Causa raíz (3 agujeros que se combinaban):**

1. **Chatwoot ignora `per_page`** en `/conversations/{id}/messages` (su
   `MessageFinder` da como máximo los últimos **20** sin cursor). El código
   pedía 40/100 y creía traerlos: tras 2 días, lo acumulado más allá de 20
   mensajes **no se recuperaba nunca**.
2. **La pasada de puesta al día podía pasar los 60 s de Vercel** → 504 → el
   dashboard no refrescaba y la siguiente pasada repetía el trabajo enorme.
3. **Android no siempre dispara `visibilitychange`** al volver de un sueño
   largo, y el websocket de Supabase podía quedar cerrado sin reconectar.
   Y con la app cerrada, si el webhook directo no estaba puesto, nadie
   escribía en Supabase.

### Arreglo

- **`src/lib/sync-chatwoot.ts`**: nuevo `traerMensajesCw` con cursor
  **`after=<último id guardado>`** (páginas de 100 hasta alcanzar, máx. 6 por
  pasada) y retroceso con `before` en modo `completa`. Las pasadas tienen
  **presupuesto de 45 s** (`presupuestoMs`, param `?presupuesto=` en la ruta):
  cortan limpiamente y devuelven **`pendientes`** en vez de morir con 504.
  El modo rápido cuenta los chats con novedades que no cupieron en los 8.
- **`src/app/page.tsx`**: si una pasada reporta `pendientes`, se encadena
  otra a los 1,5 s (tope 40) hasta ponerse al día. Al volver a la app se
  escuchan **`resume` (Capacitor), `focus` y `online`** además de
  `visibilitychange` (debounce 2 s) y se reconecta el realtime si quedó
  cerrado.
- **`servidor/docker-compose.yml`**: servicio **`sync-cron`** — sondeo delta
  cada 30 s + pasada normal cada 10 min, 24/7, aunque la app esté cerrada
  (`docker compose up -d sync-cron` en el VPS).
- **`vercel.json`**: cron diario de reparación (`completa=1&max=30`,
  compatible con el plan gratis) como red de seguridad.
- **Pruebas**: `scripts/prueba-sincronizacion-rapida.mjs` — el mock ahora
  imita el `MessageFinder` real (20 sin cursor / 100 con `after`), corregido
  un bug del mock (`convId` sin definir) y agregadas pruebas de backfill de
  120 mensajes y del presupuesto: **34 comprobaciones OK**. `esbuild` quedó
  como devDependency (la prueba antes se saltaba en silencio sin él).
- **Docs**: `SINCRONIZACION-CHATWOOT.md` (sección 2026-12-04 con la tabla de
  capas y los pasos de activación) y `servidor/README.md` (sync-cron).

**Para activar:** merge → Vercel despliega solo; en el VPS
`docker compose up -d sync-cron`; verificar que el webhook directo de
Chatwoot esté puesto (es el camino instantáneo, <1 s). El botón 🔄 diagnostica
qué eslabón falla (QR de Evolution caducado sigue siendo la causa típica de
que el WhatsApp Personal deje de recibir).

---

## Build 2026-11-10 (v1.3.7): el buscador busca en todo el CRM y dice dónde está el contacto

**Qué se pidió:** que el buscador no busque solo en la categoría que está
abierta, sino en todo el CRM, y que ubique el número o el contacto.

**Causa:** el buscador de la bandeja filtraba la lista de la subcategoría
abierta: primero aplicaba la etapa (Nuevo Lead, En Consulta, Archivados,
Spam…) y después el texto. Un contacto que estaba en otra etapa no aparecía y
la lista salía vacía aunque existiera en el CRM. En Cartera pasaba lo mismo con
el selector de grupo (Personal / Templo).

### Arreglo

- **`src/lib/buscador-global.ts` (nuevo, funciones puras)** — un solo motor
  para los dos buscadores:
  - **Número** escrito como sea: con o sin `+`, con espacios, guiones o
    paréntesis; sin el indicativo (`305 402 1111` encuentra
    `+57 305 402 1111`); con el `0` / `00` de marcado (`0985 123456`,
    `0057…`); pegando un enlace `wa.me/…`; o solo una parte del número. Mira
    `telefono_display`, `telefono` y `numero_whatsapp`.
  - **Nombre** puesto a mano (`nombre_manual`), sin importar mayúsculas ni
    tildes y con las palabras en cualquier orden (`lopez maria` encuentra
    «María López»). El nombre que carga WhatsApp sigue sin usarse (regla de
    `PRIORIDAD-TELEFONO-Y-POR-LEER.md`).
  - **Orden:** la coincidencia más exacta primero; a igual coincidencia, chats
    activos → archivados → spam → fichas sin chat, y arriba el de actividad
    más reciente.
- **Bandeja de Chats (`src/app/page.tsx`)**:
  - Al escribir, la lista pasa a ser el resultado de **todo el CRM** (todas
    las etapas, Archivados y Spam) con el aviso «Buscando «x» en todo el CRM ·
    N resultados». El carrusel de subcategorías se atenúa y sus contadores no
    cambian.
  - Cada resultado dice **«📍 Está en [etapa / ARCHIVADOS / SPAM]»** y muestra
    el número cuando el título es el nombre.
  - **Al abrir un resultado la bandeja se ubica en su subcategoría** (el chip
    queda marcado y centrado en el carrusel) y el texto buscado se conserva.
    Estando en Por leer / En seguimiento / Archivados se conserva esa lista si
    el chat pertenece a ella.
  - Tocar una subcategoría o la ✕ cierra la búsqueda y vuelve a la lista
    normal.
  - Los clientes registrados **sin chat en la bandeja** también salen: si
    deben pagos, la fila lleva a su ficha en Cartera; si no, queda marcada
    «SIN CHAT».
  - Se pintan los 60 mejores resultados y un botón «Ver todos» para el resto,
    para que escribir no se vuelva lento en el teléfono.
  - Si la bandeja llega con exactamente 1.000 chats (el tope por consulta de
    Supabase), el buscador avisa de que un contacto más antiguo puede no
    aparecer. La carga de chats sigue siendo una sola consulta, sin paginar.
  - El carrusel se centra con `scrollTo` sobre el propio carrusel (antes
    `scrollIntoView`): con el teclado abierto no mueve el resto de la
    pantalla. Al volver del chat a la lista deja a la vista la subcategoría
    activa.
- **Cartera**: con texto en su buscador busca en los **dos grupos** (mientras
  se escribe ignora el selector Personal / Templo / Todas) con el mismo motor,
  y cada fila lleva la etiqueta «📍 grupo». Sigue listando solo clientes con
  pagos pendientes.
- **Diferencias con el filtro anterior:** se ignoran las tildes; los dígitos
  dentro de un texto solo cuentan como teléfono si son 7 o más («paciente 12»
  ya no trae todos los números que contienen 12); un campo con solo espacios o
  signos (`+`, `()`) no busca. Buscar por el texto del último mensaje sigue
  funcionando solo dentro de Archivados, como antes. El contador de Archivados
  (chip y columna del Pipeline) ya no se encoge con lo escrito en el buscador.

### Verificación

- `npm run test:buscador` ✅ **105/105** (nuevo,
  `scripts/prueba-buscador-global.mjs`: formatos de número, nombres, orden,
  ubicación, fichas sin chat; 5.000 chats + 5.000 clientes se recorren en
  ~14 ms).
- `npx tsc --noEmit` ✅ · `npm run build` ✅ · `npm run test:tiempo` ✅ (60/60)
- Pantalla completa (`CRMApp`) montada en jsdom con un Supabase simulado
  (arnés temporal, no se guarda en el repo): **86/86** comprobaciones del
  recorrido (buscar desde otra etapa, abrir y quedar ubicado, Archivados,
  Spam, formatos de número, flujo del teléfono con el botón Atrás, «Ver
  todos», fichas sin chat, Cartera), el aviso de los 1.000 chats (sale con
  1.000; no sale con 999 ni con 1.001) y un volcado de todas las vistas
  **sin** búsqueda idéntico antes y después del cambio.
- **No probado** contra la base de datos real, en un navegador real ni en el
  teléfono: el entorno donde se hizo el cambio no tiene acceso a ninguno.
- La APK carga la web en vivo: **no hay que reinstalarla**; basta el deploy de
  Vercel al hacer merge.

## Build 2026-11-10 (v1.3.6): los chats del WhatsApp Personal vuelven a actualizarse + botón 🔄 con diagnóstico

**Síntoma reportado:** «no me está actualizando las conversaciones en el chat
del CRM, que tengo en el WhatsApp personal».

**Causas encontradas (varias, se arreglaron todas):**

1. **El sondeo del chat abierto sólo miraba UNA conversación de Chatwoot.** El
   CRM une en una fila las conversaciones del WhatsApp API y las del WhatsApp
   Personal (Evolution) de un mismo cliente, pero el sondeo de 6 s pasaba sólo
   `chatwoot_conversation_id` (la principal): los mensajes que entraban por la
   OTRA bandeja no aparecían nunca. Ahora se pasan todos los ids
   (`conversacionId=12,34`) y el servidor los sincroniza en la misma llamada.
2. **`sinNovedades` saltaba para siempre chats sin marca de actividad**: si el
   listado venía sin `last_non_activity_message_at`, `0 <= ultMs - 3000` era
   siempre cierto → el chat no se volvía a mirar aunque llegaran mensajes.
3. **Tolerancia de reloj de 3 s → 90 s.** Al enviar desde el CRM,
   `ultimo_mensaje_en` se escribe con el reloj de Vercel; la actividad de
   Chatwoot lleva el reloj del VPS de Contabo. Con el VPS atrasado, la
   respuesta rápida del cliente quedaba «más vieja» que lo guardado y el
   sondeo la saltaba hasta el siguiente mensaje o la pasada completa.
4. **Hambre de cupos en el sondeo rápido:** con la tolerancia de ±3 s, todos
   los chats ya sincronizados re-qualificaban como «novedad» cada 45 s y los
   8 más recientes se comían los 8 cupos por pasada. Una pasada limpia ahora
   se recuerda 10 minutos (invalidación inmediata si cambia la actividad).
5. **Bandeja congelada sin realtime:** si el websocket de Supabase no llega
   (típico en la APK) y el webhook ya había guardado el mensaje, ningún
   sondeo lo repintaba. Ahora el sondeo reporta `actividad_maxima_ms`
   (también de los chats omitidos) y el dashboard refresca cuando Chatwoot va
   adelantado a lo pintado + refresco de respaldo cada ~60 s.
6. **Realtime vacío por caché de mapa obsoleta:** tras escribir una
   conversación, el mapa en memoria (10 s) seguía con los valores viejos → el
   siguiente sondeo re-PATCHeaba lo mismo → recargas de lista sin mensajes.
   El mapa ahora se actualiza tras cada escritura.

### Diagnóstico con veredicto (nuevo)

- **`GET /api/chatwoot/sync?diagnostico=1`**: revisa la cadena
  WhatsApp Personal → Evolution → Chatwoot → Supabase y devuelve hallazgos
  con severidad y solución (estado de la instancia `personal` de Evolution,
  bandejas por inbox con su última actividad, frescura de Supabase, reloj del
  VPS).
- **Botón 🔄 Chatwoot**: ahora ejecuta una reparación completa acotada
  (`completa=1&max=30`) y muestra el veredicto debajo del buscador; si algo
  está roto, abre un aviso con el eslabón fallido y cómo arreglarlo. Antes el
  botón no decía nada: fallar era invisible.
- **Runbook** con la tabla «veredicto → causa → arreglo» al principio de
  `SINCRONIZACION-CHATWOOT.md`.

### Otras mejoras de la misma pasada

- Listado de bandeja con **`status=all` en una sola llamada** (respaldo al
  bucle por estado si el Chatwoot instalado no lo soporta): cubre
  open+pending+snoozed con la mitad de llamadas.
- Verificación por id exacto en la deduplicación con **una** consulta ligera
  en vez de tres (el webhook baja de 10 a 8 round-trips).
- `max` param en `/api/chatwoot/sync` (10–100) para pasadas completas
  acotadas.

### Verificación

- `node scripts/prueba-sincronizacion-rapida.mjs` ✅ **27/27** (nuevas:
  sondeo multi-id del chat unificado, `actividad_maxima_ms` en pasada idle,
  diagnóstico de la cadena; arregladas 4 comprobaciones que fallaban en main
  desde la llegada del estado `pending` y de las lecturas ligeras).
- `npx tsc --noEmit` ✅ · `npm run build` ✅ · `npm run test:tiempo` ✅ (60/60)
- La APK carga la web en vivo: **no hay que reinstalarla**; basta el deploy de
  Vercel al hacer merge.

## Build 2026-10-09 (v1.3.5 / APK code 9): corregir fallo «Something went wrong» al guardar contactos en Android con permiso activo

**Síntoma:** al pulsar **Guardar en teléfono** en Android (con el permiso de Contactos ya activado), seguía mostrando el error `No se pudo guardar … en la agenda del teléfono (Something went wrong.). Revisa que la app tenga el permiso de Contactos y vuelve a intentarlo.`

**Causa raíz:**
1. Como la APK carga la web en vivo (`https://templo-mistico-crm.vercel.app`), cualquier APK instalada antes de `ContactSaverPlugin` (o el respaldo a `Contacts.createContact`) entraba por `@capacitor-community/contacts` pasando `phones: [{ type: PhoneType.Mobile, number, isPrimary: true }]` y `name: { given, family: null }`.
2. En `@capacitor-community/contacts` (`Contacts.java` línea 233), `if (phone.isPrimary)` ejecuta `op.withValue(Phone.IS_PRIMARY, true)` pasando un `Boolean` (`true`) en vez de un `Integer` (`1`). Cuando el proveedor nativo de Android (`ContactsProvider2.java`) evalúa `mValues.getAsInteger(Data.IS_PRIMARY) == 0`, `ContentValues.getAsInteger("is_primary")` falla con `ClassCastException: java.lang.Boolean cannot be cast to java.lang.Number`, devuelve `null`, y al desempaquetar `null == 0` lanza `NullPointerException`, por lo que el plugin rechazaba siempre con `"Something went wrong."`.
3. Además, `CreateContactInput.java` usa `nameObject.optString("family")` cuando la propiedad `family` está presente en el JSON, convirtiendo `family: null` en el texto `"null"` cuando el cliente tiene un nombre de una sola palabra.

### Arreglo
- **`src/lib/contacts.ts`**:
  - Se elimina `isPrimary: true` al llamar a `Contacts.createContact` (evitando el `Boolean` en `Data.IS_PRIMARY` que hace explotar a `ContactsProvider2`) y sólo se incluye `family` cuando `familia` tiene texto. Así el guardado directo funciona de inmediato incluso en APKs ya instaladas sin necesidad de reinstalar.
  - Si `ContactSaver` está disponible en la APK se intenta primero y, si falla por cualquier motivo de la ROM, reintenta automáticamente con `Contacts.createContact`.
  - Si la lectura previa de toda la agenda (`Contacts.getContacts`) falla habiendo permiso concedido, no bloquea el guardado: continúa y crea el contacto igualmente.
  - Si el contacto se insertó pero Android tardó unos milisegundos en asignarle el `CONTACT_ID` agregado, comprueba si el número ya aparece en la agenda antes de reportar error.
- **`ContactSaverPlugin.java` y `WhatsAppPersonalPlugin.java`**:
  - `ContactSaverPlugin` incluye `StructuredName.DISPLAY_NAME`, elimina `Phone.IS_PRIMARY` innecesario y añade reintentos automáticos si la ROM rechaza `ACCOUNT_TYPE = null`.
  - `WhatsAppPersonalPlugin` declara `READ_CONTACTS` y `WRITE_CONTACTS` bajo el mismo alias `contacts` para que pedir permiso desde cualquier pantalla conceda lectura y escritura a la vez.

## Build 2026-10-09 (v1.3.4 / APK code 8): consecutivo de nombres y cero duplicados al guardar en el teléfono

**Qué se pidió:** que el contacto se guarde **directo en la agenda del teléfono**
y que, si ya hay un contacto con el mismo nombre, la app le añada un consecutivo
(`Marta López 2`, y si ya hay un 2 entonces `Marta López 3`, y así sucesivamente).

**Estado anterior:** el consecutivo ya existía, pero había dos huecos:

1. Si el mismo cliente ya estaba guardado (mismo nombre **y** mismo teléfono),
   tocar «Guardar en teléfono» otra vez creaba igualmente `Marta López 2`
   repetida con el mismo número.
2. Con el **permiso de Contactos denegado**, la app abría en silencio el menú
   del `.vcf` en vez de explicar por qué no podía guardar directo; si se marcó
   «no volver a preguntar», Android ni siquiera mostraba el diálogo de permiso
   y parecía que «no guarda directo».

### Arreglo

- Antes de crear el contacto la APK compara nombre **y** teléfono:
  - nombre nuevo → se guarda tal cual;
  - nombre repetido con otro número → consecutivo automático (2, 3, 4…,
    tomando siempre el más alto que exista, sin reutilizar borrados);
  - mismo nombre y mismo teléfono → avisa «ya estaba guardado» y no duplica.
  - mayúsculas y tildes no afectan la comparación (`MARTA LOPEZ` = `Marta López`).
- Si el permiso de Contactos está denegado, el aviso ahora dice cómo activarlo
  (Ajustes › Aplicaciones › Templo Místico CRM › Permisos › Contactos) en vez
  de abrir el menú de importación sin explicación.
- La APK pasa a **1.3.4 (versionCode 8)** para que Android acepte la actualización.
- Nueva prueba automática `npm run test:contactos`: simula la agenda Android y
  verifica los seis casos anteriores con el código real de la app.

### Verificación

- `npm run test:contactos` ✅ (8 escenarios contra una agenda simulada)
- `npx tsc --noEmit` ✅ · `npm run build` ✅ · `npm run test:tiempo` ✅ (60/60)

## Build 2026-10-09 (v1.3.3 / APK code 7): reparar «Something went wrong» al guardar contactos

**Síntoma:** al pulsar **Guardar en teléfono**, Android mostraba «Something went wrong».

**Diagnóstico:** el texto coincide con el rechazo genérico de
`@capacitor-community/contacts` cuando `Contacts.createContact()` no obtiene un
ID del proveedor Android. El plugin oculta la excepción del `applyBatch`, por lo
que no era posible ver la causa exacta desde la app. Este flujo guarda en la
agenda local del propio teléfono: no hace una llamada al servidor Ubuntu ni a
Supabase, así que el servidor nuevo no es el origen del mensaje.

### Arreglo

- `ContactSaverPlugin.java` inserta directamente un contacto Android con sólo
  las filas de nombre y teléfono; ya no envía filas vacías de empresa,
  cumpleaños y nota que pueden hacer que algunos proveedores rechacen todo el
  lote.
- Si no se puede leer/escribir en la agenda o el proveedor devuelve un error,
  la app abre la hoja para importar el `.vcf` en Contactos, en vez de dejar al
  usuario bloqueado con el error genérico. También queda como respaldo para
  APKs Android antiguas que aún no tienen el plugin propio.
- La APK se identifica ahora como **1.3.3 (versionCode 7)** para que Android
  acepte la actualización con el plugin nativo.

### Verificación

- `npm run build` ✅
- `npx cap sync android` ✅
- No se compiló el APK localmente: este entorno no tiene JDK/Android SDK; el
  workflow `.github/workflows/build-apk.yml` lo genera al publicar el cambio.

## Build 2026-09-21 (v6): «Sincronizar» ya no depende del trigger de la huella

**Síntoma que reportó el Templo:** «no me deja sincronizar las respuestas rápidas».
El aviso era el de la migración de «duplicados»:

```text
No se pudo subir una respuesta: "No contesta":
null value in column "huella" of relation "respuestas_rapidas" violates not-null constraint
```

La causa sigue siendo la documentada en el build del 22/09 (la migración
`fix_migraciones_duplicadas_idempotentes` borraba seis triggers y sólo recreaba
las policies). Lo nuevo es que **la app ya no necesita ese trigger para
sincronizar**: antes había que correr el SQL en Supabase y, si no se corría, el
botón no hacía nada.

### Lo que cambió

- **`src/lib/respuestas-rapidas-fila.ts` (nuevo, compartido cliente/servidor)**:
  - `huellaDeRespuestaRapida()` calcula `md5(tipo || chr(31) || coalesce(hash_bytes, contenido))`
    en la app, con codificación UTF-8 para que coincida byte a byte con el
    `md5()` de Postgres (con tildes y emojis incluidos). La fila viaja con la
    huella puesta: si el trigger existe, Postgres la recalcula con el MISMO
    valor; si no existe, la respuesta se publica igual.
  - `insertarFilaBiblioteca()` / `actualizarFilaBiblioteca()` reintentan sin las
    columnas que la base todavía no tenga (`huella`, `hash_bytes`) y sin el id
    cuando no es UUID, en vez de devolver el error crudo al operador.
  - `pistaParaOperador()` traduce cada fallo a QUÉ hacer: trigger de la huella
    (`20260922000001_restaurar_triggers_perdidos.sql`), tabla ausente
    (`20260913000001_respuestas_rapidas.sql` o `MIGRAR-A-NUEVO-SUPABASE.sql`),
    políticas RLS, columna `hash_bytes` y bucket, y distingue «sin conexión con
    Supabase» de «esquema incompleto».
- **`src/lib/respuestas-rapidas.ts`**: `obtenerRemotas()` e `insertarPendiente()`
  usan ese módulo (adiós a las copias locales de los clasificadores de error) y
  todos los avisos llevan la pista accionable.
- **`/api/respuestas-rapidas/sincronizar`**: antes se tragaba en silencio los
  errores de inserción que no eran duplicados; ahora publica cada pendiente con
  la huella calculada y devuelve `errores: ["\"Título\": motivo", …]`, así que
  la app puede decir QUÉ respuesta no subió y POR QUÉ.
- **`/api/respuestas-rapidas/diagnostico` (nuevo, sólo lectura)**: comprueba
  tabla, `huella`, `hash_bytes`, bucket `media-mensajes`, binarios que aún viajan
  en base64 y con qué credencial escribe el servidor; devuelve la lista de
  problemas y el `.sql` que hay que correr.
- **Menú de respuestas rápidas** (`src/app/page.tsx`): botón **Comprobar
  biblioteca** junto a «Sincronizar». Lo primero que hace es lo que de verdad
  importa —leer la tabla con la conexión del PROPIO dispositivo— y después
  pregunta al servidor por lo que sólo él ve (bucket, credencial) y por el `.sql`
  a correr. Si el servidor no tiene salida a internet pero el dispositivo sí,
  lo dice así en vez de asustar con un falso problema.
- **`/api/admin/migrar-respuestas-rapidas-storage`**: al pasar un base64 a
  Storage ahora escribe también `huella` (la calcula el helper), así la
  deduplicación no depende del trigger.

### Verificación

- `npm run test:rr-sync` (**nuevo**, 40 pruebas): reproduce la base del bug
  (trigger borrado + `huella` NOT NULL) y comprueba que la sincronización sube
  igual; cubre esquema sin `huella`, sin `hash_bytes`, tabla ausente, dos
  teléfonos con el mismo audio, el endpoint de sincronización (data-URI → bucket,
  ids inválidos, errores por respuesta) y el diagnóstico (incluido el caso «sin
  red»). **40 OK**
- `npm run test:rr-storage` ✅ · `npm run test:sql-triggers` ✅ (22) ·
  `npm run test:tiempo` ✅ (60) · `npm run test:audio` ✅ · `npm run test:remux` ✅
- `tsc --noEmit` ✅ · `npm run build` ✅

### Para el Templo

- La biblioteca compartida vuelve a sincronizar **en cuanto se despliegue esta
  rama** (la APK carga la web desplegada, no hace falta recompilar el APK).
- Para dejar la base perfecta (y recuperar los otros cinco triggers: ventana de
  24 h, no leídos, enrutado por número, `atendido`) sigue valiendo correr
  `supabase/migrations/20260922000001_restaurar_triggers_perdidos.sql` en
  Supabase → SQL Editor. Ya no es obligatorio para sincronizar.

# Build Info - Templo Místico CRM

**Fecha:** 2026-09-19 (rama `arena/01a0ba5c-templo-mistico-crm`)
**Commit:** (ver git log)
**Branch:** arena/01a0ba5c-templo-mistico-crm

## Build 2026-09-22: «no me deja sincronizar» — la migración de «duplicados» borraba triggers

**Síntoma:** al pulsar **Sincronizar** en respuestas rápidas:

```text
No se pudo subir una respuesta: "No contesta":
null value in column "huella" of relation "respuestas_rapidas" violates not-null constraint
```

**Causa raíz (una sola, y explica más cosas):**
`supabase/migrations/20260920000001_fix_migraciones_duplicadas_idempotentes.sql`
hacía `DROP TRIGGER` de **seis** triggers para poder volver a aplicar migraciones
viejas sin el error «trigger already exists»… y sólo recreaba las **policies**.

```text
trg_clientes_atendido · clientes_enrutar_por_numero · conversaciones_enrutar_cliente
trg_incrementar_no_leidos_entrante · respuestas_rapidas_calcular_huella · trg_actualizar_ultimo_entrante
```

Como es la última migración por fecha, la base quedaba sin ellos: no había forma
de volver a crearlos. Consecuencias, todas silenciosas menos la primera:

| Trigger borrado | Lo que rompía |
| --- | --- |
| `respuestas_rapidas_calcular_huella` | `huella` es `NOT NULL` y nadie la calculaba → **toda** inserción fallaba (el error de arriba: sincronizar era imposible) |
| `trg_actualizar_ultimo_entrante` | `conversaciones.ultimo_entrante_en` / `ultimo_entrante_api_en` se quedaban congeladas (comprobado en vivo: mensajes entrantes del 19/09 y marcas del 15/09) |
| `trg_incrementar_no_leidos_entrante` | los no leídos dejaban de subir |
| `clientes_enrutar_por_numero` | un lead nuevo no se enlazaba solo por número |
| `conversaciones_enrutar_cliente` | una conversación nueva no arrastraba al cliente del número |
| `trg_clientes_atendido` | `atendido` no se marcaba al pasar a «consulta hecha» |

**Comprobado contra el Supabase real (sólo lectura):** las seis respuestas
rápidas guardadas el 15/09 tienen `huella = md5(tipo || chr(31) || hash_bytes)`
(el trigger funcionaba entonces) y las marcas `ultimo_entrante_en` no se mueven
desde el **15/09 22:39** aunque hay mensajes entrantes del **19/09 23:18**.

### Arreglo

- **`supabase/migrations/20260922000001_restaurar_triggers_perdidos.sql`** (nuevo):
  vuelve a crear los seis triggers, con `DROP IF EXISTS` previo e idempotente.
  Antes de cada uno comprueba con `to_regprocedure` que la función exista (si
  falta, avisa con un `NOTICE` en vez de reventar) y al final recalcula las
  marcas viejas con `recalcular_ultimos_entrantes()` y `sincronizar_no_leidos()`.
- **`20260920000001_fix_migraciones_duplicadas_idempotentes.sql`**: se quitó el
  bloque que borraba los triggers (ya no hace falta: todas las migraciones usan
  `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER` propios).
- **`MIGRAR-A-NUEVO-SUPABASE.sql`**: al final ahora incluye la restauración de
  triggers y la fecha de entrada a la etapa, así el paquete también deja la base
  sana si se vuelve a correr.
- **`src/lib/respuestas-rapidas.ts`**: cuando falla una subida, el aviso ahora
  explica el caso conocido («falta el trigger que calcula la huella: corre
  20260922000001…») en vez de dejar el error crudo de Postgres.
- **`scripts/prueba-migraciones-triggers.mjs`** (nuevo, `npm run test:sql-triggers`):
  guardia de regresión — ningún `.sql` puede dejar uno de esos seis triggers
  borrado sin recrearlo, y la migración de restauración tiene que reponerlos
  todos. **22 pruebas OK**.
- La página de importación (puerto 4173) ahora muestra **un solo SQL** para
  pegar en Supabase (repara los triggers + agrega `clientes.estado_desde`) en
  `/reparar.sql`.

## Build 2026-09-19 (v5): «No contesta» cuenta desde la etapa y sale por WhatsApp Personal

**Problema:** «No contesta» contaba desde el último mensaje del cliente, no desde
que el chat entra a esa pestaña; y si la ventana de 24 h de Meta ya estaba cerrada,
esos clientes no recibían nada.

### Arreglo

- **Reloj de la etapa**: `supabase/migrations/20260921000002_estado_desde_recordatorios.sql`
  agrega `clientes.estado_desde` (fecha de entrada a la etapa) y un trigger que la
  actualiza en cada cambio de etapa. Los clientes que ya existían toman como fecha
  de entrada su último mensaje por el WhatsApp API. «Datos» sigue contando desde el
  último mensaje del cliente.
- **Canal por etapa**: los recordatorios de «No contesta» salen por el chat de
  **WhatsApp Personal** del cliente (conversación `fuente = evolution`), donde la
  ventana de 24 h de Meta no existe. Si el cliente no tiene chat personal, se usa el
  del API con su ventana, y si tampoco hay, se cuenta en
  `conteo.omitidas.sinChatPersonal` con su aviso.
- **Compatibilidad**: si la migración aún no está corrida, el nodo pide las
  conversaciones sin `estado_desde`, sigue funcionando con el reloj del último
  mensaje y lo avisa (`avisos`, `estadoDesdeDisponible = false`).
- El diagnóstico suma `canalPorEtapa`, `relojPorEtapa`, `estadoDesdeDisponible`,
  `conteo.enviadosPorPersonal` y `conteo.errorChatPersonal`.
- `scripts/simular-recordatorios.mjs` refleja lo mismo: columna de canal y chat,
  reloj de la etapa y sin ventana de 24 h para el WhatsApp Personal.
- Verificación: **116 pruebas OK** (12 nuevas para «No contesta»: 20 min en la
  etapa no sale, 40 min sale por el personal, 48 h → plantilla 4, sin chat personal
  se omite con aviso, sin migración se usa el último mensaje).

## Build 2026-09-19: los recordatorios de WhatsApp API vuelven a salir (Supabase nuevo)

**Problema:** los recordatorios automáticos de WhatsApp API no llegaban.

### Diagnóstico (verificado contra el proyecto real, no supuesto)

- **La etiqueta `bot-pausado` vetaba a los clientes correctos**: el workflow no
  enviaba a los chats con esa etiqueta, pero Luna la pone justo cuando envía la
  lista de requisitos y pasa el chat a **Datos**. En el CRM había **102 chats
  abiertos** con `bot-pausado` frente a **129** en `etapa-datos`: casi todos los
  candidatos quedaban silenciados por la propia etiqueta del flujo. Ahora
  `bot-pausado` no veta (siguen vetando `recordatorios-pausados`, `perdido`,
  `lead-perdido` y `spam`) y el diagnóstico informa `etiquetasQueApagan` y el
  desglose `conteo.omitidas.porEtiqueta`.
- **Salía un solo recordatorio por pasada (la causa que quedaba)**: los nodos Code
  leían `$input.item` (un único ítem) en vez de `$input.all()` (la tanda completa),
  así que el envío se cortaba en el primer chat de la lista. Comprobado contra el
  Supabase real: el 19/09 a las 19:35 UTC se registró **un solo envío** cuando
  había **10 clientes** en Datos/No contesta con su tiempo cumplido (4 h, 6 h,
  18 h, 20 h, 22 h…). Ahora los tres nodos recorren la tanda completa y el
  workflow **ya no lleva «Procesar uno a uno» ni bucle**: la cadena es
  `Cada 15 minutos → Buscar → Enviar → Registrar`. El builder fuerza la cadena, el
  modo «Run Once for All Items» y **falla** si vuelve a aparecer un bucle.
- **La variante no correspondía al tiempo sin contestar**: antes se elegía por el
  número de avisos previos. Ahora la plantilla se elige por tiempo sin contestar
  (30 min → 1 · 3 h → 2 · 12 h → 3 · 23 h 30 → 4), no se repite la misma en 24 h y
  la pasada tiene un tope de 60 envíos.
- **El bucle estaba conectado al revés** (arreglo anterior, ya sin efecto porque el
  bucle se eliminó): el nodo «Procesar uno a uno» tiene las salidas 0 = `done` y
  1 = `loop`, los ítems viajan por `loop` y `done` entrega `[]` hasta terminar
  (comprobado en `SplitInBatchesV3.node.ts`). Con el envío conectado a `done` no se
  enviaba nada. Dejó de ser un riesgo al quitar el nodo del workflow.
- Las credenciales del código apuntan al proyecto `zcljlddtcoyfyvshlyfk` y
  responden: `recordatorios_whatsapp` existe y la service_role lee y escribe.
  El proyecto **no** era el problema.
- El último recordatorio registrado era del **10/09/2026**. Justo ahí dejó de
  salir el intento de la etapa *Datos*.
- Causa: el workflow pedía `pipeline_etapas?grupo=eq.templo` y después comparaba
  por nombre. El CRM crea y edita las etapas con `grupo = 'general'`
  (`agregarEtapaPipeline` en `src/app/page.tsx`), así que al unificar el pipeline
  **Datos** quedó en `general`: el workflow no la reconocía y no enviaba nada.
  También exigía `clientes.grupo = 'templo'`, lo que descartaba a los chats que
  el operador había movido a la cartera Personal.

### Arreglo (`n8n/03-recordatorios-whatsapp-por-etapa.json`)

- Las etapas se reconocen **solo por NOMBRE, en todo el pipeline** (sin filtrar
  por grupo), sin acentos ni mayúsculas y admitiendo sufijos («Datos (API)»).
- El canal lo decide la **conversación** (`fuente = 'meta_business'`), no
  `clientes.grupo`.
- **Los candidatos salen de Supabase**, no del listado de Chatwoot. Antes la
  búsqueda pedía `conversations?status=open` por páginas y luego una consulta por
  chat: con 271 chats abiertos la pasada se quedaba a medias y solo atendía al
  primero de la lista (el 19/09 salieron 2 mensajes en vez de 11). Ahora es **una
  sola consulta** a `conversaciones` con `clientes!inner`, el tiempo sin contestar
  sale de `ultimo_entrante_api_en` y Chatwoot solo se usa para enviar y para
  verificar alguna hora. El diagnóstico se abre con `version` y un `resumen` de una
  línea, más `omitidasPorChat` con el motivo de cada descarte.
- Si falta una etapa, el workflow **no revienta**: lo informa en un ítem final
  de diagnóstico (`_diagnostico: true`) con `etapasReconocidas`,
  `etapasDelPipeline`, `conteo.omitidas.*` y `avisos`: en una sola mirada se ve
  por qué no salió nada.
- **Ventana de 24 h**: fuera de ella Meta rechaza el texto libre, así que no se
  intenta el envío (antes fallaba en silencio).
- El nodo de envío guarda el motivo exacto devuelto por Chatwoot/Meta en el
  campo `error` (antes solo quedaba en los logs del servidor).
- Las **credenciales van escritas dentro de cada nodo** (esta instancia de n8n
  no permite variables de entorno). Cambiar de proyecto Supabase es editar solo
  `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` en los tres nodos.
- `n8n/recordatorios/CODIGO-PARA-PEGAR.md` trae los tres nodos completos con las
  llaves dentro para copiar y pegar a mano en n8n.
- El código de los nodos ya no vive dentro del JSON: se edita en
  `n8n/recordatorios/code/*.js` y se regenera con `npm run build:recordatorios`.
- **Seguridad**: `/api/media/download` adjuntaba el token de Chatwoot a cualquier
  URL del mismo servidor, así que servía también `/api/v1/...` (se comprobó que
  devolvía las conversaciones con el token de administrador). Ahora de ese host
  solo se permiten rutas de `/rails/active_storage/`, que es de donde salen los
  archivos del chat.
- `npm run simular:recordatorios`: prueba en seco con datos reales (qué saldría, qué
  espera tiempo y qué queda fuera de la ventana de 24 h). Extrae las reglas del
  propio workflow, así que no puede desincronizarse.
- Verificación: `npm run test:recordatorios` — **116 pruebas OK** sobre el código
  real de los nodos (Chatwoot y Supabase simulados), incluidas las consultas
  exactas validadas contra el proyecto real. Detalle en
  `n8n/03-README-recordatorios.md`.

## Build 2026-09-16: las notas de voz del chat vuelven a sonar (reproductor robusto)

**Problema:** las notas de voz del chat no se reproducían y la burbuja se veía
"vacía" (onda sin sentido, duración `…` y el botón de play sin efecto ni
explicación).

### Diagnóstico (verificado contra el proyecto real, no supuesto)

- Los adjuntos están bien: en `mensajes` ya no queda ningún audio en `data:` ni
  ninguna URL `http://` (mezcla de contenido bloqueada por el navegador). Las
  notas apuntan o al bucket público `media-mensajes` o a Chatwoot
  (`crmesteban.duckdns.org/rails/active_storage/...`).
- Los objetos de Storage existen y son públicos: el objeto de una nota real
  responde en `/storage/v1/object/info/public/...` con `size: 84229` y
  `content_type: audio/ogg`.
- El remuxer WebM→OGG está sano: con un WebM/Opus REAL generado por ffmpeg, el
  `remuxWebmToOgg` del repo produce un OGG que ffmpeg/libopus decodifica entero
  (3,01 s de audio con señal, RMS 0,088), con y sin el preroll de 300 ms y tanto
  con tamaños conocidos como en versión "streaming" (Segment/Cluster sin
  tamaño, que es lo que escribe MediaRecorder).
- Conclusión: el fallo estaba en el reproductor del navegador, no en los
  archivos ni en la migración a Storage.

### Arreglo (`src/components/VoiceNotePlayer.tsx`)

- El audio se resuelve UNA vez con `resolveMediaBlob` (fetch directo y, si el
  navegador no puede, el proxy `/api/media/download`, que es el único que puede
  poner el `api_access_token` de Chatwoot/Evolution) y esos bytes se le dan al
  `<audio>` como `blob:` URL. Antes el elemento siempre recibía la URL remota
  cruda: si el host no permitía CORS o exigía cabeceras, la reproducción HTML5
  no arrancaba nunca y el único respaldo era el WebAudio.
- La duración ahora sale exacta (el archivo ya está en memoria): con OGG/Opus y
  `preload="metadata"` sobre URL remota el navegador a menudo no la calcula y la
  burbuja se quedaba en `…`, que es justo el aspecto de "nota vacía".
- El fallo ya no es silencioso: la burbuja muestra icono + mensaje + botón
  **Reintentar** (antes `hasError` se asignaba y nunca se pintaba; `AlertCircle`
  estaba importado sin usar y `onError` sólo podía ponerlo a `false`).
- Un chat con cientos de notas ya no abre cientos de descargas simultáneas:
  cola de 2 en paralelo (`pedirTurnoDeDescarga`), y se libera el `blob:` URL al
  cerrar la burbuja.

### Verificación

- `npm run test:audio` (nuevo, `scripts/prueba-reproductor-audio.mjs`) — ✅ 22
  comprobaciones: monta el componente real en jsdom y verifica que un audio que
  sólo se consigue por el proxy acaba con `src="blob:..."` y suena, que un audio
  imposible muestra el aviso y el botón Reintentar (y que reintentar vuelve a
  descargar), y que la cola limita a 2 descargas. **La misma prueba falla en 6
  puntos contra el reproductor anterior**, que dejaba `src` apuntando a la URL
  de Chatwoot y la burbuja en `0:00 …` sin ningún aviso.
- `npm run test:remux` ✅ · `npm run test:tiempo` ✅ (60) ·
  `npm run test:rr-storage` ✅ · `npm run check:luna` ✅ (80)
- `npx tsc --noEmit` ✅ · `npm run build` ✅
- Es sólo web: se activa con el deploy de Vercel, sin rebuild del APK.

## Build 2026-09-15: ventana de 24 h, fechas en el chat, guardado en Google y etapa Vencidos

Cuatro cosas pedidas: (1) ver cuánto queda de la ventana de 24 h en los chats del
WhatsApp API, (2) marcas horizontales de fecha dentro de TODOS los chats,
(3) guardar los contactos también en la cuenta de Google y (4) que los chats que
vencen en el WhatsApp API se vayan solos a la etapa «Vencidos», que se responde
desde el WhatsApp Personal.

### 1. Ventana de 24 h (WhatsApp API / Meta)

- El contador se calcula desde el **último mensaje del CLIENTE**, que es la regla real
  de Meta (no desde el último mensaje propio). Dentro de la ventana se puede responder
  con texto libre; fuera, WhatsApp API solo acepta plantillas aprobadas.
- Se muestra en tres sitios, solo en los chats del WhatsApp API (fuente `meta_business`):
  - **Lista de chats**: chip junto a la hora (`⏳ 21 h 32 min`).
  - **Cabecera del chat abierto**: pastilla con el tiempo restante.
  - **Barra "Responde desde ..."** sobre el compositor, siempre visible al escribir.
  - El tooltip de los tres explica a qué hora se cierra la ventana y cuándo escribió
    el cliente por última vez.
- Colores por urgencia: verde (más de 6 h) → ámbar (≤ 6 h) → naranja parpadeante
  (≤ 1 h) → rojo cuando ya cerró, con el tiempo transcurrido (`cerrada hace 3 h`).
- Los chats de WhatsApp Personal (Evolution, `👤`) no muestran ventana: esa regla es
  exclusiva del WhatsApp API.
- Datos: `conversaciones.ultimo_entrante_en`, mantenida por un trigger con cada
  mensaje (aunque la app esté cerrada). Si la migración todavía no está aplicada, el
  dashboard calcula la marca con una consulta corta (una vez por minuto, solo chats
  del API con mensajes de los últimos 8 días) y en cuanto exista la columna deja de
  consultar.
- Archivos: `src/lib/tiempo-chat.ts` (lógica pura), `src/components/VentanaWhatsApp.tsx`
  (chip/pastilla/barra), `src/app/page.tsx` (cálculo, respaldo y pintado).

### 2. Marcas de fecha en el historial

- Línea horizontal con la fecha centrada cada vez que cambia el día, en todos los
  chats (API y Personal), y el chat continúa debajo como siempre.
- Textos estilo WhatsApp: `Hoy` · `Ayer` · día de la semana (últimos 7 días, `Sábado`)
  · `17 de julio` · con año si es de otro año (`20 de diciembre de 2025`). El tooltip
  lleva la fecha larga (`sábado, 20 de diciembre de 2025`).
- La marca se dibuja solo cuando el mensaje cambia de día respecto al anterior (el
  primero del historial también la lleva), así que un chat con meses de historial no
  repite la fecha en cada mensaje.
- Archivos: `src/components/DivisorFecha.tsx` + `src/lib/tiempo-chat.ts`.

### 3. Contactos en la cuenta de Google

- Nuevo botón **"Guardar en cuenta Google"** en la ficha del cliente, junto al de
  "Guardar en teléfono".
- Flujo sin configuración: se genera la ficha `.vcf` y se abre el menú de compartir
  (Share de Capacitor en la APK, Web Share en el navegador; si no hay hoja de
  compartir, se descarga el `.vcf`). Al elegir **Contactos / Google Contacts** y la
  cuenta de Google, el contacto queda en la nube y también en el teléfono.
- El guardado nativo de la APK (`Contacts.createContact`) sigue igual y no cambia.
- Detalle y camino alternativo (escritura directa en la cuenta Google con plugin
  nativo) en `GUARDAR-CONTACTOS-GOOGLE.md`.
- Archivos: `src/lib/contacts.ts` (`construirVCard`, `descargarVCard`,
  `guardarContactoEnGoogle`) y `src/app/page.tsx` (botón y avisos).

### 4. Etapa «Vencidos» (WhatsApp API → WhatsApp Personal)

- Cuando la ventana de 24 h de un chat del WhatsApp API se cierra, ese número ya no
  permite responder con texto libre: el CRM lo pasa solo a la etapa **Vencidos**
  (cuenta `evolution` = WhatsApp Personal) para continuar la conversación ahí.
- Reglas:
  - Solo se mueven los chats cuya etapa responde el **WhatsApp API**
    (`cuenta_responsable = 'meta_business'`). Los que ya estaban en una etapa del
    **WhatsApp Personal** nunca se tocan.
  - Sin margen de cortesía: se mueven en cuanto la ventana vence.
  - Se ejecuta al abrir el CRM, así que también traspasa de una vez el historial que
    ya estaba vencido, y luego cada minuto (los que vencen en el momento se van solos).
  - Si el cliente vuelve a escribir **por el API** y la ventana se reabre, el chat
    **regresa solo** a la etapa donde estaba antes de vencer (memoria en
    `clientes.estado_antes_vencido`, que también se guarda al mover a mano).
  - Los chats spam y archivados no se mueven; la etapa Vencidos no se puede borrar.
  - Si una escritura falla (por ejemplo, migración pendiente), el CRM espera 5 minutos
    antes de reintentar, en vez de repetir el error cada 15 segundos.
  - Seguridad: la etapa Vencidos **no se inventa** si no está en la base. Sin la
    migración 20260919 el motor no mueve nada (y avisa en la consola): mover un chat a
    una etapa inexistente lo haría desaparecer del pipeline y del listado.
- Interruptor en **Ajustes → «Traspaso automático a Vencidos»** (`config_general.vencidos_auto`,
  `true` por defecto); avisa al dashboard al instante para no esperar la recarga.
- Archivos: `src/lib/tiempo-chat.ts` (reglas puras: `decidirTraspasoVencidos`,
  `tieneChatApi`, `ultimoEntranteApiDeConversacion`), `src/app/page.tsx` (motor de
  traspaso, chips con el canal del API), `src/components/AjustesPanel.tsx` (interruptor),
  `src/lib/sync-chatwoot.ts` (mantiene `ultimo_entrante_api_en`).
- Detalle completo en `VENCIDOS-WHATSAPP-API.md`.

### Verificación

- `npm run test:tiempo` (`scripts/prueba-tiempo-chat.mjs`) — ✅ 60 pruebas, 0 fallos:
  umbrales y textos de la ventana, duraciones, último entrante (ignora los enviados),
  etiquetas de fecha por día/semana/mes/año, coherencia entre la marca de la base de
  datos y los mensajes en pantalla, y las cuatro reglas de Vencidos (mover, no tocar
  etapas del Personal, volver a la etapa anterior, sin margen).
- `npx tsc --noEmit` ✅ · `npm run build` ✅
- Vista previa del diseño sin tocar datos: `preview-ventana-24h.html`.
- **Todo es web**: se publica con el deploy de Vercel y NO necesita APK nueva.

### Migración nueva

- `supabase/migrations/20260918_ventana_24h_whatsapp_api.sql` — columna
  `conversaciones.ultimo_entrante_en`, índice parcial de entrantes, relleno del
  historial, trigger por mensaje y RPC `recalcular_ultimos_entrantes()` para reparar
  todo de una vez. Sin ella la app funciona (respaldo), pero el contador es menos
  exacto en los chats viejos.
- `supabase/migrations/20260919_vencidos_a_whatsapp_personal.sql` — etapa `vencidos`
  (cuenta `evolution`), columna `clientes.estado_antes_vencido`, índice parcial y
  función de consulta `clientes_vencidos_whatsapp_api()`. Sin ella el traspaso
  funciona, pero se pierde el regreso automático a la etapa anterior.

## Build 2026-09-01: audios de respuestas rápidas a Supabase Storage

**Problema:** los audios (e imágenes) de la biblioteca de respuestas rápidas vivían
dentro de `respuestas_rapidas.contenido` como data-URI base64, hasta ~8 MB por nota de
voz. Como la biblioteca se descarga COMPLETA en cada «Sincronizar con todos» y en cada
evento de realtime de la tabla, cada teléfono volvía a bajar todos los megabytes cada
vez — el mismo agujero de Egress que ya se tapó para los adjuntos del chat
(`20260916_media_storage.sql`), pero multiplicado por todos los operadores.

### Solución
- `src/lib/media-format.ts` (nuevo): helpers puros (data-URI ↔ bytes, MIME/extensión,
  rutas del bucket, subida) que usan TANTO el servidor como el teléfono. Antes la subida
  sólo existía en `media-storage.ts`, que depende de la service role y de `Buffer`, así
  que el navegador no podía usarla.
- `src/lib/md5.ts` (nuevo): MD5 en JS puro. Hace falta que la huella del archivo sea la
  MISMA en el navegador, en `node:crypto` y en `md5()` de Postgres; `crypto.subtle` sólo
  trae SHA-256 y exige contexto seguro.
- `src/lib/respuestas-rapidas.ts`: al publicar una respuesta pendiente, el binario se
  sube al bucket `media-mensajes` (carpeta `respuestas-rapidas/AAAA-MM/`) y en la tabla
  queda la URL pública. Detalles:
  - El objeto se nombra con el MD5 del archivo → dos teléfonos que suben el mismo audio
    escriben en la misma ruta y no dejan copias en el bucket.
  - La deduplicación ya no puede hacerse sobre el texto (una URL no representa el
    archivo): se guarda `hash_bytes` y la `huella` de la tabla pasa a ser
    `md5(tipo + hash_bytes)`. Un teléfono que todavía tiene el base64 en caché reconoce
    la copia publicada y no la vuelve a insertar.
  - Si la subida falla se publica el base64 (plan B, no se pierde nada) y la migración
    de Ajustes lo pasa a Storage después.
  - Borrar una respuesta liberada del bucket sólo borra el objeto si ninguna otra
    respuesta ni ningún mensaje del chat lo está usando.
  - Sin la migración SQL aplicada la app sigue funcionando: si `hash_bytes` no existe,
    reintenta sin esa columna.
- `src/app/page.tsx`: `enviarRespuestaRapida` manda ahora la URL (a través de
  `adjuntoParaEnviar`) en vez del base64 incrustado.
- `src/app/api/send-message/route.ts`: acepta `fileUrl`. El servidor descarga el archivo
  de Storage dentro de la misma región y lo envía; el teléfono no baja 6 MB para volver a
  subirlos. El mensaje enviado apunta al MISMO objeto, así que no se duplica en el bucket.
- `src/app/api/admin/migrar-respuestas-rapidas-storage/route.ts` (nuevo) + botón en
  Ajustes («Ahorro de datos · Supabase → Migrar N audios de respuestas rápidas»): mueve
  los `data:` históricos a Storage por lotes con presupuesto de tiempo, calcula la huella
  y unifica las filas repetidas que aparezcan al recalcularla.
- `supabase/migrations/20260917_respuestas_rapidas_a_storage.sql` (nueva): columna
  `hash_bytes`, huella basada en el hash, recálculo y eliminación de duplicados y comentario
  de las columnas. **Hay que ejecutarla antes de migrar.**

### Verificación
- `npm run test:rr-storage` (`scripts/prueba-respuestas-rapidas-storage.mjs`) — ✅ 32
  pruebas, 0 fallos: vectores del RFC 1321 y coincidencia con `node:crypto`, subida al
  bucket con la huella como nombre, URL (no base64) en la tabla, dos teléfonos con el
  mismo audio = una sola fila, plan B sin Storage, envío por URL, borrado seguro del
  objeto y tolerancia a la tabla sin `hash_bytes`.
- `npx tsc --noEmit` ✅ · `npm run build` ✅ · `npm run check:luna` ✅ (no toca Luna,
  pero es la otra suite del repo)

## Build 2026-08-29 (APK 1.3.2): barra de estado mimetizada con la app (pantalla uniforme)

**Problema:** la franja superior del teléfono (donde Android muestra la hora,
la batería y las notificaciones) se veía de otro color distinto al fondo del
CRM, porque la web no se dibujaba bajo esa zona y el sistema pintaba el fondo
de la ventana nativa (gris/blanco según el modo del teléfono).

### Solución web (se activa al desplegar en Vercel)
- `src/app/layout.tsx`: el viewport ahora declara `viewport-fit=cover`, así la
  interfaz se dibuja a pantalla completa y el fondo del CRM llega hasta el
  borde físico, por detrás de la barra de estado (edge-to-edge). Es lo que la
  documentación de Capacitor 8 recomienda.
- `src/app/globals.css`: variables `--safe-area-inset-top/right/bottom/left`.
  En la APK las rellena Capacitor con los valores reales del teléfono; en
  navegador/PWA usan `env(safe-area-inset-*)` (0 en escritorio, notch del
  iPhone en PWA).
- `src/app/page.tsx`:
  - El contenedor raíz reserva el hueco de la barra de estado con
    `pt-[var(--safe-area-inset-top)]` → el contenido (bandeja, chats,
    pipeline, tareas…) empieza justo debajo de la hora, pero el FONDO morado
    oscuro continúa por detrás de la barra: franja y app del mismo color.
  - La barra de navegación inferior crece hasta cubrir la zona de gestos de
    Android (`calc(4rem + safe-area-inset-bottom)`) y `main` acompaña con el
    margen equivalente, para que la pantalla también sea uniforme por abajo.
- `src/components/ChatImage.tsx`: el visor de imágenes a pantalla completa
  también respeta la franja superior/inferior.
- `src/lib/theme.ts`: al cambiar el tema (oscuro/claro/sistema) se sincronizan
  las barras del sistema de la APK:
  - Plugin nativo propio `StatusBarTheme` (nuevo): pinta la barra de estado y
    de navegación con el color exacto del tema (`#090d16` oscuro,
    `#f1f3f7` claro) y elige iconos blancos u oscuros. En Android 14 y
    anteriores es lo que da el color uniforme; en Android 15+ el color lo
    pone la propia web (edge-to-edge) y el plugin sólo ajusta los iconos.
  - Plugin interno `SystemBars` de Capacitor 8: se alinea su estilo para que
    una rotación de pantalla no revierta los iconos.

### Solución nativa (APK)
- `android/.../StatusBarThemePlugin.java` (nuevo) + registro en
  `MainActivity.java`.
- `android/app/src/main/res/values/colors.xml` (nuevo):
  `tm_window_background = #090D16` (el mismo fondo del tema oscuro del CRM).
- `styles.xml`: `AppTheme.NoActionBar` usa ese color como `windowBackground`,
  `statusBarColor` y `navigationBarColor` → sin franja gris/blanca arriba ni
  destello blanco durante la carga, desde el primer frame.
- Versión: `versionName` 1.3.2, `versionCode` 6.
- `npm run build` ✅ · `tsc --noEmit` ✅ · XML nativos validados ✅

## Build 2026-08-28 (2): latencia de sincronización 1–2 s + barra de cuenta a una línea

### Latencia Chatwoot → dashboard (objetivo: 1–2 s)
- `/api/chatwoot/webhook` es ahora el camino PRINCIPAL y va por la vía rápida:
  si la conversación ya existe, hace 1 búsqueda y luego **inserta el mensaje y
  actualiza el resumen en paralelo** (antes eran ~6–10 consultas en serie y
  descargaba 400 mensajes para deduplicar uno solo). Dedupe por ventana
  temporal (±150 s, la que usa la huella) + verificación exacta por id.
  Acepta también `message_updated` (pies de foto al instante; nunca inserta
  filas nuevas con ese evento). Idempotente ante reintentos de Chatwoot.
- Sondeo del dashboard adaptativo (antes: una pesada cada 20 s):
  - chat abierto: delta cada **2.5 s** (lock propio);
  - bandeja: delta cada **5 s**;
  - reparación completa: al abrir la app, al volver de estar oculta y cada 3 min;
  - cada tipo de sondeo tiene su candado (antes el sondeo del chat y el de la
    bandeja se bloqueaban entre sí).
- Modo `?rapido=1` en `/api/chatwoot/sync`: 1 listado de Chatwoot (100/página,
  antes 5×25 en serie) + **1 solo mapa** de Supabase para decidir qué chats
  cambiaron. Los chats sin novedades cuestan 0 consultas (antes: 4 por chat,
  incluyendo un `PATCH clientes` inútil en cada pasada que disparaba el
  realtime y hacía recargar la lista del teléfono cada 20 s).
- Caché anti-rebombe en el servidor: un chat ya revisado que no cambió no se
  re-descarga durante 45 s (se invalida sola cuando Chatwoot reporta nueva
  actividad; la reparación completa la ignora).
- `upsertCliente`/`upsertConversacion` ya no escriben cuando nada cambió
  (menos eventos realtime vacíos = lista más estable y más barata).
- El webhook de Chatwoot sigue siendo **recomendadísimo**: con él el mensaje
  entra al CRM en <1 s empujado por Chatwoot; el sondeo rápido es la red de
  seguridad (2–3 s) si el webhook no está o falla.
- Pruebas: `node scripts/prueba-sincronizacion-rapida.mjs` (16 checks con
  Chatwoot+PostgREST simulados: idle=2 consultas, webhook≤6 round-trips,
  idempotencia, message_updated seguro). `npm run build` ✅ · `tsc --noEmit` ✅

### Barra de cuenta sobre el compositor (móvil)
- El campo "Responde desde: … • Etapa: …" + aviso 🔔 "En seguimiento" ahora es
  **siempre una sola línea**: trunca con "…" (el detalle completo va en el
  `title`), etiquetas cortas en móvil ("Desde: 👤 Personal · Hoy ✓") y el área
  de mensajes puede encogerse (`min-h-0`). Antes, con etapas largas + la
  campana, hacía wrap a 2–3 líneas, empujaba el área de escritura y el botón
  de envío de audio quedaba tapado tras la barra de navegación.
- Compositor: input encoge antes de que los iconos salten de línea; botón de
  mic/audio con `aria-label`; cabecera del chat con nombre/teléfono truncables
  para que los botones nunca queden fuera de pantalla.

## Build 2026-08-28: notas de voz nativas por WhatsApp API + orden de pestañas

### Notas de voz nativas (burbuja de nota de voz en vez de "audio simple")
- El conversor WebM→OGG/Opus era válido (verificado con decodificador OGG/Opus
  independiente, payload byte a byte idéntico). El problema era que el envío DIRECTO a
  Meta fallaba en silencio (el motivo quedaba solo en los logs del servidor) y la nota
  caía al adjunto de Chatwoot, que sólo reenvía el flag `voice` desde la v4.15.0.
- `src/lib/meta-voice-note.ts` reescrito:
  - Credenciales del canal WhatsApp Cloud, en orden: env `META_VOICE_API_TOKEN` /
    `META_VOICE_PHONE_NUMBER_ID` → `config_general` (claves `meta_voice_token` /
    `meta_voice_phone_number_id`) → `provider_config` del inbox de Chatwoot (éste último
    solo si el token de Chatwoot es administrador).
  - La consulta de la conversación de Chatwoot ya no es fatal: si el id guardado está
    obsoleto se usa el número que ya tiene el CRM.
  - Reintento automático si Meta responde 5xx (el FormData se reconstruye por intento).
  - El motivo del fallo ahora viaja en la respuesta de `/api/send-message`
    (`audioReason`) y se muestra en el aviso de la app: "La nota se envió, pero llegó
    como audio simple… Motivo: …".
- `src/components/AjustesPanel.tsx`: sección nueva "Notas de voz · WhatsApp API" en
  Ajustes: Access Token del canal WhatsApp Cloud + Phone Number ID, guardados en
  `config_general`. Con eso la app habla directa con Meta (`voice: true`) y la nota
  llega como burbuja de nota de voz nativa, sin depender del rol del token de Chatwoot.
- Verificación: `npm run build` ✅ · smoke test de `sendVoiceNoteViaMeta` con fetch
  mockeado ✅ (directo por env, reintento 5xx, reasons legibles) · remuxer re-verificado
  ✅ (páginas OGG válidas + decodificación independiente).

### Orden de subcategorías en la bandeja de chats
- Las pestañas de la bandeja ahora siguen el MISMO ORDEN del pipeline, con la única
  diferencia de que "Por leer" y "En seguimiento" van fijas en las posiciones 2 y 3:
  `Etapa 1 · Por leer · En seguimiento · Etapa 2 · Etapa 3 · …`
- Spam y Archivados se quedan al final, como antes.

## Build anterior — 2026-08-25 (rama `arena/01a036a2-templo-mistico-crm`)

## Build Next.js
- Comando: npm run build
- Output: .next/ (server) y out/ (static para APK)
- Tamaño .next: 86M
- Tamaño out: 736K
- Estado: ✅ compilación verificada (sin errores)

## APK (automática en GitHub Actions)
- Workflow activo en `.github/workflows/build-apk.yml` (el token del agente no tiene
  permiso `workflows` en GitHub, así que no puede modificarlo: los cambios de CI se
  aplican desde el navegador, ver `ARREGLAR-BUILD-APK.md`)
- **Build APK en rojo desde el 14/09/2026 — arreglo pendiente de aplicar** (2 líneas):
  Google retiró el paquete `tools` del Android SDK y `android-actions/setup-android@v3`
  lo pide por defecto. Instrucciones exactas en `ARREGLAR-BUILD-APK.md`
  (ojo: solo subir a `@v4` NO basta, hay que añadir `packages: 'platform-tools'`)
- Una vez activo, en cada push a `arena/**` o `main`: compila el APK debug en la
  nube, lo sube como artefacto y lo commitea en `apk/templo-mistico-crm-debug.apk`
- App ID: com.templomistico.crm
- App Name: Templo Místico CRM
- Version: 1.3.2 (definida en `package.json` y usada por Android; `versionCode` 6)
- WebDir: out · La APK carga https://templo-mistico-crm.vercel.app (server.url)
  → los cambios web van live con el deploy de Vercel, sin rebuild del APK

## Migraciones pendientes (Supabase SQL Editor)
- supabase/migrations/20260918_ventana_24h_whatsapp_api.sql ← **nueva** (ventana de 24 h del WhatsApp API; si ya la aplicaste, vuelve a aplicarla: ahora también crea `ultimo_entrante_api_en`)
- supabase/migrations/20260919_vencidos_a_whatsapp_personal.sql ← **nueva** (etapa Vencidos + memoria de la etapa anterior)
- supabase/migrations/20260829_nombre_manual_prioridad_telefono.sql
- supabase/migrations/20260830_enrutar_leads_por_numero.sql
- supabase/migrations/20260902_luna_etapas_expediente.sql  ← nueva (Luna por etapas)
- supabase/migrations/20260903_mensajes_id_chatwoot.sql   ← nueva (mensajes perdidos)
- supabase/migrations/20260904_eliminar_cliente_completo.sql (eliminación completa v1)
- supabase/migrations/20260905_eliminar_cliente_total.sql   ← nueva (eliminación total v2)
- supabase/migrations/20260907_llamadas_seguimiento_contactos.sql ← nueva (etapa En seguimiento + alerta diaria)
- supabase/migrations/20260915_sincronizacion_respuestas_rapidas_unica.sql (biblioteca compartida y elimina duplicados exactos)
- supabase/migrations/20260916_media_storage.sql ← nueva (bucket media-mensajes para adjuntos del chat)
- supabase/migrations/20260917_respuestas_rapidas_a_storage.sql ← nueva (audios/imágenes de respuestas rápidas a Storage + columna hash_bytes)

## Luna por etapas (nuevo)
- Workflow importable: `n8n/IMPORTAR-EN-N8N.json` (generado localmente; docs en `n8n/05-README-luna-etapas.md`)
- Luna solo responde en **Lead Nuevo** y **Datos**; en el resto se queda callada
- En Lead Nuevo saluda, se presenta, pregunta el motivo y pasa directamente a Datos
- En Datos identifica el trabajo y pide en un solo mensaje amable todos los datos completos:
  - personal: foto del rostro, nombre y apellido, y foto de la palma derecha;
  - pareja: nombre y apellido de ambos, y foto de cada uno o una sola foto juntos.
- Un nombre de pila se mantiene pendiente hasta recibir el nombre completo; un nombre parcial puede enriquecerse sin pisar datos completos
- La solicitud no usa `1.`, `2.` ni `3.`; en audio ya no dice «uno punto» y no pierde el último dato
- Solo después de que Chatwoot acepta ese mensaje, Luna pausa completamente el chat para que continúe un operador
- Verificación: `npm run check:luna` (70 pruebas sobre el código real de los nodos) — ✅ 0 fallos
- Regenerar: `npm run build:luna` → `IMPORTAR-EN-N8N.json` (importar en n8n, llaves dentro,
  sin versionar) y `05-luna-etapas.github.json` (versionado, sin secretos, usa $env)
- El n8n del Templo tiene N8N_BLOCK_ENV_ACCESS_IN_NODE: por eso el archivo importable
  lleva las llaves dentro y no usa $env

### Nuevas funciones de ese build
- Número de teléfono con prioridad sobre el nombre (formato +país, ej: +573054021111)
- Nombre manual editable (✏️) que es el único nombre que se muestra
- Pestaña "Por leer": chats de todas las categorías con mensajes sin leer
- Enrutado de leads por número: publicidad → Lead Nuevo del WhatsApp API Templo
- Mover de etapa sincroniza el grupo (Personal ↔ Templo)
- Eliminación completa del cliente y sus datos: al volver a escribir entra como lead nuevo
- 🗑️ Eliminar ahora también borra el chat de WhatsApp y las **fichas de Luna**
  (custom_attributes con motivo, nombres, fotos y etapa) vía `/api/clientes/eliminar`.
  Detalle en `ELIMINAR-CLIENTE-COMPLETO.md`
- Pruebas: `npm run test:eliminar` (endpoint + limpieza de Luna) y
  `npm run test:eliminar:sql` (función SQL contra PostgreSQL real) — ✅ 0 fallos
- Guardar el contacto directamente en la agenda Android con consecutivo automático si ya existe el nombre (o descargar vCard en web/PWA)
- Botón de llamada para WhatsApp Personal: valida que el contacto esté guardado e intenta abrir la voz nativa (con respaldo al chat Personal)
- Etapa y chip "En seguimiento" junto a "Por leer", con aviso diario local en la APK a las 9:00 a. m.
- Los mensajes con imagen ahora conservan y muestran su texto/pie de foto
