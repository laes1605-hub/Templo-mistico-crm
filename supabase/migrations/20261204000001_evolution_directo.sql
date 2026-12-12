-- ============================================================================
-- Entrada directa desde Evolution API (WhatsApp Personal)
-- ----------------------------------------------------------------------------
-- Permite que /api/evolution/webhook y /api/evolution/sync guarden mensajes
-- entrantes y salientes (incluidos los enviados desde el celular) directo en
-- Supabase sin depender de Chatwoot, garantizando cero duplicados mediante el
-- ID único de WhatsApp (key.id).
-- ============================================================================

-- 1) Columna de deduplicación por ID de WhatsApp
ALTER TABLE public.mensajes
  ADD COLUMN IF NOT EXISTS whatsapp_message_id text;

COMMENT ON COLUMN public.mensajes.whatsapp_message_id IS
  'ID único del mensaje en WhatsApp/Evolution (key.id) para evitar duplicados.';

-- 2) Índice único parcial (garantiza cero duplicados por conversación)
CREATE UNIQUE INDEX IF NOT EXISTS mensajes_conv_wa_id_uidx
  ON public.mensajes (conversacion_id, whatsapp_message_id)
  WHERE whatsapp_message_id IS NOT NULL;

-- 3) Asegurar que Realtime esté publicado para las tablas del chat y estado
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mensajes', 'conversaciones', 'clientes', 'config_general'] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;
