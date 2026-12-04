# 🛠 MENSAJES QUE NO LLEGABAN AL DASHBOARD — ARREGLO DEFINITIVO

**Fecha:** 2026-09-06 · **Problema reportado:** los mensajes de los clientes
sí llegaban al chat de Chatwoot, pero nunca cargaban en el dashboard del CRM.

---

## 🕳 2026-12-04: «si dejo de abrir la app ~2 días, ya no se actualiza nada»

**Diagnóstico (verificado en el código):** la arquitectura tenía 3 agujeros
que se combinaban justo en ese escenario, más un requisito que faltaba:

1. **Chatwoot IGNORA `per_page` en el historial de mensajes** (su
   `MessageFinder` devuelve como máximo los **últimos 20** sin cursor). El
   código pedía `per_page=40/100` y creía traer 40/100: tras 2 días cerrada,
   en chats con movimiento sólo se recuperaban 20 mensajes y **el resto se
   perdía para siempre**. Ahora se usa el cursor **`after=<último id
   guardado>`** (hasta 100 por página, ascendente) y se pagina hasta alcanzar;
   en modo reparación (`completa`) además se retrocede con `before`.
2. **La pasada de puesta al día podía morir con un 504 de Vercel.** Tras días
   cerrada hay decenas de chats con novedades; procesarlos todos podía pasar
   el límite de 60 s de la función → respuesta 504 → el dashboard no
   refrescaba nada y la siguiente pasada repetía el mismo trabajo enorme.
   Ahora la pasada tiene un **presupuesto de 45 s**: corta limpiamente,
   devuelve JSON válido con lo hecho y un campo **`pendientes`**, y el
   dashboard **encadena otra pasada a los 1,5 s** hasta ponerse al día.
3. **Android no siempre avisa al volver.** Sólo se escuchaba
   `visibilitychange`; tras un sueño largo el WebView puede no dispararlo y
   el websocket de Supabase quedar cerrado sin reconectar. Ahora también se
   escuchan **`resume` (Capacitor), `focus` y `online`**, con debounce, y si
   el realtime está cerrado se reconecta en el acto.
4. **Con la app cerrada no había quien sondeara.** El dashboard sólo sondea
   mientras está abierto; si el webhook directo de Chatwoot no está puesto
   (o n8n está caído), nadie escribía en Supabase hasta reabrir la app.

### Qué se agregó para que esté SIEMPRE al día (app abierta o cerrada)

| Capa | Qué hace | Latencia |
|---|---|---|
| **Webhook directo** (Chatwoot → `/api/chatwoot/webhook`) | El camino principal: cada mensaje se guarda al instante | <1 s |
| **`sync-cron` en el VPS** (`servidor/docker-compose.yml`) | Sondeo delta cada 30 s + pasada normal cada 10 min, 24/7 | ≤30 s |
| **Cron de Vercel** (`vercel.json`, 1×/día, plan gratis) | Reparación profunda de las 30 conversaciones más recientes | red de seguridad |
| **Sondeos de la app** (al abrir, 12 s bandeja, 6 s chat abierto) | Refrescan lo que se ve + encadenan pasadas si hay `pendientes` | 2–12 s |

### Pasos para activarlo (una sola vez)

1. **Merge a `main`** → Vercel despliega (el cron diario se registra solo).
2. **En el VPS** (`ssh` → `cd /opt/templo`): actualizar el repo y
   `docker compose up -d sync-cron`. Verificar: `docker compose logs -f sync-cron`.
3. **Webhook en Chatwoot** (si aún no está): Ajustes → Integraciones →
   Webhooks → `https://templo-mistico-crm.vercel.app/api/chatwoot/webhook`
   con `message_created` (+ `message_updated` y `conversation_created`).
4. Si el WhatsApp Personal deja de recibir: casi siempre es el **QR de
   Evolution caducado** → reconectar en `/manager` (ver tabla de más abajo).
   El botón **🔄 Chatwoot** del CRM dice exactamente qué eslabón falló.

**Prueba local:** `node scripts/prueba-sincronizacion-rapida.mjs` — ahora el
mock imita el `MessageFinder` real (20 sin cursor / 100 con `after`) e incluye
pruebas de backfill de 120 mensajes acumulados y del presupuesto de tiempo
(34 comprobaciones). `esbuild` quedó como devDependency para que la prueba
corra de verdad (antes se saltaba en silencio si no estaba instalado).

---

## 🚨 2026-11-10: «no se actualizan los chats del WhatsApp Personal»

**Primer paso (10 segundos, sin salir del CRM):** pulsa el botón **🔄 Chatwoot**
junto al buscador. Ahora hace dos cosas:

1. **Reparación completa** de las 30 conversaciones más recientes (historial
   incluido, sin depender del webhook ni de n8n).
2. **Diagnóstico de la cadena** WhatsApp Personal → Evolution → Chatwoot →
   Supabase, con veredicto visible debajo del buscador y, si algo está roto,
   un aviso que dice **qué eslabón falló y cómo arreglarlo**.

El mismo diagnóstico se puede ver en JSON abriendo:

```
https://templo-mistico-crm.vercel.app/api/chatwoot/sync?diagnostico=1
```

### Qué revisar según el veredicto (en orden de frecuencia)

| Veredicto | Causa | Arreglo |
|---|---|---|
| «El WhatsApp Personal está desconectado de Evolution» | La sesión QR del número personal caducó (pasa solo; es LA causa típica) | Abre `https://evo-crmesteban.duckdns.org/manager` y escanea el QR de la instancia `personal`. También sirve `GET /instance/connect/personal` con la cabecera `apikey` |
| «No se pudo verificar el WhatsApp Personal: falta EVOLUTION_API_KEY» | A Vercel le falta la llave | Añádela en Vercel → Settings → Environment Variables (la misma de `/opt/templo/.env`) |
| «Chatwoot no responde» | El servidor Contabo está caído o el token cambió | `ssh` al servidor → `cd /opt/templo && docker compose ps`; revisa `CHATWOOT_URL`/`CHATWOOT_API_TOKEN` en Vercel |
| «La sincronización Chatwoot → Supabase está quedándose atrás» | El sondeo/webhook falla al guardar (migración pendiente, llave de Supabase) | Pulsa 🔄 (repara); si persiste, revisa los logs de `/api/chatwoot/sync` en Vercel y aplica las migraciones pendientes de `supabase/migrations/` |
| «Cadena sana» pero el chat sigue igual | El mensaje nunca llegó a Chatwoot | Escribe un mensaje de prueba desde otro teléfono; si no aparece ni en Chatwoot, es la reconexión QR (primer caso) |

### Arreglos de código incluidos en esta pasada (2026-11-10)

1. **El sondeo del chat abierto vigila TODAS las conversaciones de Chatwoot
   del chat unificado.** Un cliente puede tener una conversación en el inbox
   del WhatsApp API y OTRA en el del WhatsApp Personal (Evolution): el CRM las
   une en una sola fila, pero el sondeo de 6 s sólo miraba la principal → los
   mensajes que entraban por la otra bandeja no aparecían nunca (hasta la
   pasada de la bandeja o la de reparación). Ahora `conversacionId=12,34`
   sincroniza varias a la vez.
2. **`sinNovedades` ya no salta para siempre chats sin marca de actividad.**
   Si el listado de Chatwoot venía sin `last_non_activity_message_at`, la
   comparación `0 <= ultMs - 3000` daba «sin novedades» eterno.
3. **Tolerancia de reloj ampliada a 90 s.** `ultimo_mensaje_en` se escribe con
   el reloj de Vercel al enviar desde el CRM, pero la actividad de Chatwoot
   lleva el reloj del VPS: si el VPS iba atrasado, la respuesta rápida del
   cliente quedaba «más vieja» que lo guardado y el sondeo la saltaba.
4. **Fin del hambre de cupos en el sondeo rápido.** Los chats ya sincronizados
   volvían a contar como «novedad» cada 45 s y ocupaban los 8 cupos por
   pasada, dejando fuera a los demás. Ahora una pasada limpia se recuerda
   10 minutos (se invalida sola en cuanto cambia la actividad del chat).
5. **`status=all` en una sola llamada** (con respaldo por estado si el
   Chatwoot instalado no lo soporta) y el **mapa de conversaciones se
   mantiene vivo tras cada escritura** (antes la caché de 10 s provocaba
   re-PATCHes y eventos realtime vacíos).
6. **El dashboard se repinta aunque el realtime de Supabase no llegue**
   (típico en la APK): el sondeo reporta la actividad más reciente de Chatwoot
   y, si va adelantada a lo que se está pintando, refresca la bandeja y los
   mensajes del chat abierto; además hay un refresco de respaldo cada ~60 s.
7. **Prueba local ampliada** (`node scripts/prueba-sincronizacion-rapida.mjs`):
   27 comprobaciones incluyendo el sondeo multi-id y el diagnóstico.

---


## 🔍 Causa raíz

El dashboard **no lee Chatwoot**: lee las tablas `conversaciones` y `mensajes`
de Supabase. Y hasta ahora, la única cosa que escribía esas tablas era el nodo
**"Sincronizar Supabase"** del workflow de n8n (Luna). Ese nodo tiene un solo
`try/catch` global: si **cualquier** paso falla, se pierde **todo** el evento.

Los `BUILD_INFO.md` anteriores advertían que había **migraciones pendientes**
en Supabase. Con una columna pendiente (ej: `telefono_display`,
`foto_otra_persona`, `chatwoot_message_id`), el `PATCH`/`POST` de `clientes`
devolvía 400 → el nodo abortaba → **el mensaje nunca se guardaba**, aunque
Chatwoot lo mostraba perfecto. Lo mismo pasa si n8n se cae, se desactiva o se
queda sin créditos: el dashboard se queda ciego.

## ✅ La solución: el dashboard ya no depende de n8n para ver los mensajes

### 1. Sincronización directa Chatwoot → Supabase (nueva)
- **`src/lib/sync-chatwoot.ts`**: biblioteca servidor que pregunta a Chatwoot
  (la fuente de la verdad) y repara Supabase.
  - **A prueba de migraciones pendientes:** antes de escribir consulta las
    columnas reales de cada tabla (OpenAPI de PostgREST) y descarta las que no
    existan. Nada vuelve a abortar.
  - **Anti-duplicados:** deduplica por `chatwoot_message_id` y por huella
    (tipo + contenido + ventana de tiempo). Puede coexistir con n8n sin crear
    mensajes repetidos.
  - **Respeta al CRM:** no toca `archivada`, `no_leidos`, `ultimo_leido_en`,
    `agente_activo`, `grupo`, `estado`, `nombre_manual`, notas, etc.
- **`GET/POST /api/chatwoot/sync`**: ejecuta la sincronización.
  - `?conversacionId=<id de Chatwoot>` → sincroniza un solo chat.
  - `?completa=1` → baja historial de todas las conversaciones (reparación).
- **`POST /api/chatwoot/webhook`**: webhook directo de Chatwoot a Vercel.

### 2. El dashboard se sincroniza solo (v2: objetivo 1–2 segundos)
- Al **abrir la app** sincroniza con Chatwoot (pasada completa, silenciosa).
- **Chat abierto: cada 2,5 s** (sólo ese chat; si no hay novedades, el servidor
  lo resuelve en 1 llamada a Chatwoot + 1 lectura a Supabase).
- **Bandeja: cada 5 s** en modo delta (`?rapido=1`): lista Chatwoot de 100 por
  página + un mapa único de Supabase; los chats sin cambios cuestan 0 consultas.
- Pasada **completa de reparación** al volver a la app y cada 3 minutos.
- El **webhook directo** (`/api/chatwoot/webhook`) es ahora el camino principal:
  inserta el mensaje y actualiza el resumen **en paralelo**, con dedupe por
  ventana ±150 s + id exacto (antes descargaba 400 mensajes por uno). Con el
  webhook puesto, el mensaje está en el dashboard en **<1 s**; sin él, el
  sondeo rápido lo trae en 2–3 s.
- Los sondeos ya no escriben en Supabase cuando nada cambió: cero eventos
  realtime vacíos, la lista del teléfono deja de recargarse cada 20 s.
- Botón **🔄 Chatwoot** junto al buscador para sincronizar a mano (completa).
- El realtime de Supabase sigue igual (notificaciones, contadores rojos):
  la sincronización inserta en las mismas tablas, así que las notificaciones
  y el "Por leer" funcionan como siempre.

### 3. n8n blindado (por si sigue usándose)
El nodo "Sincronizar Supabase" del workflow ahora **degrada en vez de
abortar**: si un update falla por una columna pendiente, lo omite y guarda el
mensaje igual; reintenta con payload mínimo en clientes/conversaciones; trata
el 409-duplicado como "ya guardado por otra vía". Regenerado con
`npm run build:luna` y validado: **184 pruebas, 0 fallos**.

#### 📥 Importar el workflow actualizado en n8n (sin editar nada dentro de n8n)
El repo no se conecta a tu n8n y tu n8n no puede usar `$env`, así que el
archivo importable lleva **toda la configuración por dentro**:

1. Descarga **`n8n/IMPORTAR-EN-N8N.RELLENAR.json`** (está en el repo).
2. Ábrelo con un editor de texto (Bloc de notas / VS Code) y reemplaza
   (**Ctrl+H**, "Reemplazar todo"):
   - `AQUI_OPENAI_API_KEY` → tu llave de OpenAI (`sk-...`). Es la misma que
     tiene hoy tu nodo "OpenAI Respuesta" del workflow viejo (ábrelo, copia el
     valor del header `Authorization` sin la palabra "Bearer ", o consíguela en
     platform.openai.com).
   - `AQUI_GROQ_API_KEY` → tu llave de Groq (la del nodo "Transcribir Audio";
     consíguela en console.groq.com).
   - Guarda. (La llave del audio de Luna, `sk-fish-...`, ya va embebida.)
3. En n8n: **Workflows → ⋯ (o "..." del menú) → Import from File** → elige el
   archivo. Se crea como workflow nuevo con los 61 nodos ya conectados.
4. **Desactiva el workflow viejo de Luna** (toggle Off). Importante: los dos
   usan el mismo webhook `chatwoot-mensaje` y n8n no permite dos activos con la
   misma ruta — desactiva el viejo ANTES de activar el nuevo.
5. **Activa el nuevo** (toggle On). La URL del webhook de Chatwoot **no cambia**
   (misma ruta), así que no tocas nada en Chatwoot.
6. Borra el workflow viejo cuando compruebes que el nuevo responde.

Si prefieres que el archivo se genere ya con tus llaves (para el futuro):
crea `n8n/luna/secrets.local.json` con
`{"OPENAI_API_KEY": "sk-...", "GROQ_API_KEY": "gsk_..."}` y corre
`npm run build:luna` → genera `n8n/IMPORTAR-EN-N8N.json` listo para importar
(ese archivo no se versiona: el `.gitignore` lo excluye).

> Nota: con el arreglo del dashboard (puntos 1 y 2) este paso de n8n es
> **opcional** — el CRM ya recibe los mensajes aunque n8n siga con el nodo
> viejo o caído. Importarlo hace que n8n también deje de perder mensajes.

### 4. Migración de respaldo
`supabase/migrations/20260906_sincronizacion_directa_chatwoot.sql`
(idempotente): garantiza `chatwoot_message_id`, la RPC `sincronizar_no_leidos`
y la publicación realtime de `mensajes`/`conversaciones`/`clientes`.
**El código funciona aunque no se aplique**, pero conviene aplicarla.

---

## 👤 Qué hacer después del merge (2 minutos, opcional pero recomendado)

1. **Webhook instantáneo (imprescindible para clavar los 1–2 s):** en
   Chatwoot → Ajustes → Integraciones → Webhooks → añadir
   `https://templo-mistico-crm.vercel.app/api/chatwoot/webhook`
   con el evento **message_created** (y si puedes elegir más:
   `message_updated` y `conversation_created`; este endpoint los procesa de
   forma segura e idempotente). Con esto los mensajes aparecen en el dashboard
   al instante. Puede convivir con el webhook de n8n: no se duplican.
   🔐 *Recomendado:* define en Vercel la variable `CHATWOOT_WEBHOOK_SECRET`
   con un valor aleatorio y añade `?key=ESE_VALOR` a la URL del webhook; así
   sólo Chatwoot puede escribir en el CRM (cualquier intento sin la llave
   recibe 401). Si no defines la variable, el endpoint sigue abierto como
   antes.
2. **Aplicar la migración** `20260906_sincronizacion_directa_chatwoot.sql` en
   Supabase → SQL Editor (más las pendientes anteriores si aún no están).
3. **(Opcional) Importar el workflow blindado de n8n**: pasos en el punto
   "📥 Importar el workflow actualizado en n8n" de arriba.
4. Nada más. Vercel despliega solo con el merge a `main` y la APK carga la web
   (`server.url`), así que **no hay que reinstalar la APK**.

## 🧪 Prueba local del servidor de sincronización (sin desplegar)
```
node scripts/prueba-sincronizacion-rapida.mjs
```
Simula Chatwoot y PostgREST y verifica: pasada idle = 1 consulta a Chatwoot +
1 a Supabase (0 escrituras), webhook = ≤6 round-trips, reintentos idempotentes,
`message_updated` no inserta filas nuevas y la actividad nueva del cliente
invalida la caché anti-rebombe sola.

## 🧪 Cómo probar
1. Merge → esperar el deploy de Vercel (~1 min).
2. Abrir el CRM. En 20s o menos deben aparecer los chats con sus últimos
   mensajes y los pendientes en "Por leer".
3. Abrir un chat que estuviera vacío: el historial se llena desde Chatwoot.
4. Pedirle a alguien que escriba (o escribir desde otro WhatsApp): debe
   aparecer en 2–3 s con el sondeo rápido, y en <1 s si configuraste el
   webhook del punto 1. Con un chat abierto, el sondeo puntual (2,5 s) pinta
   además el historial completo aunque n8n esté caído.
