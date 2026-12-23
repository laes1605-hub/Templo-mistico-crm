# Cómo redirigir el Egress fuera de Supabase

## Por qué subía tanto el Egress (y el Log Ingestion)

Aunque la base de datos pesaba ~67 MB y Storage ~0.47 GB, el Egress llegaba a >12 GB/mes por tres motivos combinados:

1. **Sondeo agresivo cada 2.5 s / 5 s + recarga completa cada 25 s**:
   - El dashboard consultaba `/api/evolution/sync` (que leía hasta 1.000 conversaciones + `clientes` sin caché) cada 5 s y bajaba toda la tabla `conversaciones` + `clientes` cada 25 s, además de refetchear 1.000 filas completas en cada evento Realtime de `conversaciones` o `clientes`.
   - Esto ya se optimizó en el código: ahora el sondeo corre cada 20 s / 10–20 s como respaldo, los `UPDATE` de Realtime se aplican directo en memoria, los mapas de sincronización se cachean 45 s y los chats ya cacheados sólo piden el delta.
2. **Duplicación automática de adjuntos de Chatwoot → Supabase Storage**:
   - Los audios e imágenes que ya vivían en Chatwoot (tu propio VPS) se estaban copiando al bucket `media-mensajes` de Supabase Storage, cobrando Egress en Supabase al reproducirlos.
   - Ya quedó desactivado cuando no hay almacenamiento externo S3/R2 configurado (sólo se limpian los `data:` base64 incrustados en BD).
3. **Descargas directas desde `*.supabase.co/storage/v1/object/public/...`**:
   - Ahora todas las URLs de Supabase Storage existentes se redirigen automáticamente por `/api/media/download?url=...`, que responde con caché fuerte en el borde de **Vercel CDN** (`s-maxage=31536000`), evitando lecturas repetidas a Supabase.

---

## Cómo mover el Storage 100% fuera de Supabase (Cloudflare R2 — **0 costo de Egress**)

**Cloudflare R2** incluye **10 GB de almacenamiento gratis al mes y Egress ILIMITADO a $0/GB** (también puedes usar **MinIO** en tu propio VPS de Contabo/Oracle o Backblaze B2).

### Paso 1 — Crear el bucket en Cloudflare R2
1. Entra a Cloudflare → **R2 Object Storage** → **Create bucket** (por ejemplo: `templo-media`).
2. En **Settings** del bucket → **Public access** → habilita `r2.dev subdomain` (o conecta un subdominio propio tipo `media.tudominio.com`). Copia esa URL pública (ej. `https://pub-xxxxxxxx.r2.dev`).
3. En **R2** → **Manage R2 API Tokens** → **Create API token** con permisos **Object Read & Write** para ese bucket. Copia:
   - `Access Key ID`
   - `Secret Access Key`
   - `Endpoint` S3 (ej. `https://<TU_ACCOUNT_ID>.r2.cloudflarestorage.com`)

### Paso 2 — Añadir las variables en Vercel
En **Vercel → Settings → Environment Variables**, agrega:

| Variable | Ejemplo |
| --- | --- |
| `MEDIA_S3_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `MEDIA_S3_BUCKET` | `templo-media` |
| `MEDIA_S3_ACCESS_KEY_ID` | `...` |
| `MEDIA_S3_SECRET_ACCESS_KEY` | `...` |
| `MEDIA_S3_PUBLIC_URL` | `https://pub-xxxxxxxx.r2.dev` |
| `NEXT_PUBLIC_MEDIA_PUBLIC_URL` | `https://pub-xxxxxxxx.r2.dev` *(opcional, activa copia automática en segundo plano hacia R2)* |

Haz **Redeploy** en Vercel. Desde ese instante, **todos los adjuntos nuevos y respuestas rápidas** se suben directo a R2/S3 (0 KB en Supabase Storage).

### Paso 3 — Migrar los archivos viejos que quedaron en Supabase Storage (opcional)
Una vez redesplegado con las variables de R2/S3, puedes mover los adjuntos antiguos fuera de Supabase llamando a:

```bash
# Ver cuántos quedan en Supabase Storage:
curl https://templo-mistico-crm.vercel.app/api/admin/migrar-media-storage

# Mover por lotes hacia R2/S3 (agregar &borrar_origen=1 cuando quieras vaciar el bucket de Supabase):
curl -X POST "https://templo-mistico-crm.vercel.app/api/admin/migrar-media-storage?incluir_supabase=1"
```
Repite el `POST` hasta que `pendientes_supabase` llegue a `0`.

---

## Paso 4 — Reducir el cron 24/7 del VPS (`sync-cron`) y revisar n8n
El servicio `sync-cron` de `servidor/docker-compose.yml` corría antes cada **30 s** (86.400 peticiones/mes aunque la app estuviera cerrada). Ya se ajustó en el archivo a **cada 5 min** (y pasada normal cada **60 min**). Para aplicarlo en tu VPS de Contabo:

```bash
cd /ruta/al/repo/servidor   # o donde tengas el docker-compose.yml
git pull
docker compose up -d sync-cron
```

Verifica también en Supabase → **Logs → API Gateway** si hay rutas devolviendo errores `4xx`/`5xx` repetidos, y en **n8n** que no queden workflows duplicados activos consultando Supabase en bucle.
