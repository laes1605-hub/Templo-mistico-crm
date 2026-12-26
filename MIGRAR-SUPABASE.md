# Guía rápida para migrar a un proyecto nuevo de Supabase (sin perder datos ni medias)

> Con **Cloudflare R2** activo, todas tus fotos, audios, videos y respuestas rápidas quedan fuera de Supabase. Así el proyecto nuevo arranca con **0 MB en Storage**, **~0 GB de Media Egress** y **~90 % menos Log Ingestion**.

---

## Paso 0 — Terminar de pasar las medias a Cloudflare R2 (antes de mover la BD)

1. Corrige en **Vercel → Settings → Environment Variables** (sin `<` ni `>`):
   - `MEDIA_S3_ENDPOINT` = `https://577da367d024dc0cfa6d9fc36821a407.r2.cloudflarestorage.com`
   - `MEDIA_S3_BUCKET` = `templo-media` *(el nombre exacto de tu bucket en R2)*
   - `MEDIA_S3_PUBLIC_URL` = `https://pub-954e567dda9447c187d3c01476ce25a9.r2.dev`
   - `NEXT_PUBLIC_MEDIA_PUBLIC_URL` = `https://pub-954e567dda9447c187d3c01476ce25a9.r2.dev`
2. Haz **Redeploy** en Vercel y prueba desde Contabo:
   ```bash
   curl -s "https://templo-mistico-crm.vercel.app/api/admin/migrar-media-storage?probar=1"
   ```
   Debe responder `"ok":true` y `"prueba_r2":{"ok":true,...}`.
3. Migra todas las medias antiguas a R2:
   ```bash
   rm -f /tmp/migrar-r2.log
   nohup bash -c 'while true; do R=$(curl -sS -m 55 -X POST "https://templo-mistico-crm.vercel.app/api/admin/migrar-media-storage?incluir_supabase=1&borrar_origen=1" || true); echo "$(date +%H:%M:%S) $R"; echo "$R" | grep -q "\"pendientes_supabase\":0" && break; echo "$R" | grep -q "\"ok\":false" && break; sleep 2; done' > /tmp/migrar-r2.log 2>&1 &
   tail -f /tmp/migrar-r2.log
   ```
4. Cuando termine en `0`, migra también las respuestas rápidas pendientes (tanto base64 como las que aún apuntaban a Supabase Storage):
   ```bash
   curl -s -X POST "https://templo-mistico-crm.vercel.app/api/admin/migrar-respuestas-rapidas-storage?incluir_supabase=1&borrar_origen=1"
   ```

---

## Paso 1 — Crear el proyecto nuevo de Supabase

1. En [supabase.com](https://supabase.com/dashboard) crea un proyecto nuevo en la misma región (**`sa-east-1` São Paulo** para mínima latencia desde Colombia).
2. Guarda estos datos del proyecto **NUEVO**:
   - **Project URL** (`https://<NUEVO_REF>.supabase.co`)
   - **anon public key**
   - **service_role secret key**
   - **Database Password** que elegiste al crearlo.

---

## Paso 2 — Copiar toda la base de datos (tablas, datos, funciones, triggers y RLS)

En ambos proyectos (VIEJO y NUEVO), entra en Supabase a **Connect** (botón arriba) → pestaña **ORMs / Connection String** → selecciona **Session Pooler** (importante: el *Direct connection* usa IPv6 y puede fallar en Contabo, mientras que **Session Pooler** funciona por IPv4):

- `OLD_DB` = URI del Session Pooler del Supabase **VIEJO** (ej. `postgresql://postgres.zcljlddtcoyfyvshlyfk:TU_PASS@aws-0-sa-east-1.pooler.supabase.com:5432/postgres`)
- `NEW_DB` = URI del Session Pooler del Supabase **NUEVO**

Ejecuta en tu VPS de Contabo (reutiliza la imagen Postgres 17 que ya tienes en Docker):

```bash
mkdir -p /root/backups

# 1) Exportar todo el esquema `public` (tablas, filas, funciones RPC, triggers, políticas RLS)
docker run --rm -v /root/backups:/backups pgvector/pgvector:pg17 \
  pg_dump "AQUI_PEGA_OLD_DB" \
  --schema=public \
  --no-owner \
  --no-privileges \
  --clean \
  --if-exists \
  -f /backups/supabase_public.sql

# 2) Restaurar en el proyecto NUEVO
docker run --rm -v /root/backups:/backups pgvector/pgvector:pg17 \
  psql "AQUI_PEGA_NEW_DB" \
  -v ON_ERROR_STOP=1 \
  -f /backups/supabase_public.sql
```

*(Si alguna vista/extensión da error con `--clean`, simplemente quita `--clean --if-exists` en un proyecto nuevo vacío.)*

---

## Paso 3 — Aplicar los índices de rendimiento y activar Realtime en el proyecto NUEVO

1. En el proyecto **NUEVO** de Supabase → **SQL Editor → New query**, pega y ejecuta completo el contenido de:
   `supabase/migrations/20261223000001_indices_rendimiento_crm.sql`
2. Verifica en **Database → Replication** (`supabase_realtime`) que estén activas las tablas: `conversaciones`, `mensajes`, `clientes`, `pagos`, `tareas`, `pipeline_etapas`, `respuestas_rapidas`, `config_general`.

---

## Paso 4 — Cambiar las variables en Vercel y redesplegar

En **Vercel → Settings → Environment Variables**, actualiza estas **4** variables con los valores del proyecto **NUEVO** (sin tocar las de `MEDIA_S3_*` / R2). En proyectos nuevos de Supabase (donde ya no aparece *Legacy anon*), usa la **Publishable key** (`sb_publishable_...`) y la **Secret key** (`sb_secret_...`) de **Project Settings → API Keys**:

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` ← **Publishable key** (`sb_publishable_...`) o legacy `anon`
- `SUPABASE_SERVICE_ROLE_KEY` ← **Secret key** (`sb_secret_...`) o legacy `service_role`

Haz **Redeploy** en Vercel. Tanto el CRM web como la **APK de Android** (que carga `https://templo-mistico-crm.vercel.app`) quedarán apuntando automáticamente al proyecto nuevo.

> Nota: cuando usas `sb_secret_...`, las peticiones REST directas (`sync-chatwoot.ts`, `sync-evolution.ts` y n8n) **no** deben enviar `Authorization: Bearer sb_secret_...` (solo `apikey: sb_secret_...`). El CRM ya omite `Authorization` automáticamente cuando la llave empieza por `sb_`.

---

## Paso 5 — Actualizar n8n en Contabo (`https://n8n-crmesteban.duckdns.org`)

Los flujos de **n8n** (**Luna** tiene 5 nodos con la URL/llave y **Recordatorios** tiene 3 nodos) guardan `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` dentro de sus nodos *Code*. Para no dejarte ningún nodo sin cambiar, tienes dos formas seguras:

* **Forma rápida (sin riesgo de olvidar un nodo):**
  1. En n8n, abre cada workflow activo (**Luna** y **Recordatorios**) → `...` → **Download** (te baja un `.json`).
  2. En tu PC abre el `.json` con cualquier editor (VS Code / Bloc de notas), usa **Buscar y reemplazar todo**:
     - `https://zcljlddtcoyfyvshlyfk.supabase.co` → `https://<NUEVO_REF>.supabase.co`
     - la `service_role` vieja (`eyJhbGci...5EWUU90`) → tu `service_role` **nueva**
  3. En n8n, borra/desactiva el contenido viejo → **Import from File** con el `.json` editado y pulsa **Save**.
  4. Confirma que no haya workflows duplicados o viejos activos.

---

## Paso 6 — Verificación final

```bash
curl -s "https://templo-mistico-crm.vercel.app/api/respuestas-rapidas/diagnostico"
curl -s "https://templo-mistico-crm.vercel.app/api/admin/migrar-media-storage?probar=1"
```

1. En el primer comando, `"ok": true` y `"Credencial del servidor"` en `service role`.
2. En el segundo, `"ok": true` y `"pendientes_supabase": 0`.
3. Abre el CRM, envía un mensaje de prueba y comprueba que entra en vivo sin recargar.
