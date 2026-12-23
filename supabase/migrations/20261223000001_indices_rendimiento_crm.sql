-- ============================================================================
-- Índices de rendimiento y verificación de Realtime para el CRM
-- ----------------------------------------------------------------------------
-- Acelera las lecturas principales (bandeja, historial de mensajes, deltas,
-- webhooks, tareas y clientes) para reducir latencia, CPU de Postgres y logs
-- por consultas lentas. Es 100 % idempotente (seguro de ejecutar en caliente o
-- tras restaurar un pg_dump en un proyecto nuevo de Supabase).
-- ============================================================================

-- 1) Mensajes: apertura rápida de chat (400 más recientes) y deltas
CREATE INDEX IF NOT EXISTS mensajes_conv_creado_desc_idx
  ON public.mensajes (conversacion_id, creado_en DESC);

CREATE INDEX IF NOT EXISTS mensajes_creado_desc_idx
  ON public.mensajes (creado_en DESC);

-- 2) Conversaciones: orden de bandeja, unificación por cliente y webhooks CW
CREATE INDEX IF NOT EXISTS conversaciones_ultimo_mensaje_en_idx
  ON public.conversaciones (ultimo_mensaje_en DESC NULLS LAST);

CREATE INDEX IF NOT EXISTS conversaciones_cliente_id_idx
  ON public.conversaciones (cliente_id)
  WHERE cliente_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS conversaciones_cw_id_idx
  ON public.conversaciones (chatwoot_conversation_id)
  WHERE chatwoot_conversation_id IS NOT NULL;

-- 3) Clientes y tareas: búsqueda por teléfono en webhooks/n8n y ficha rápida
CREATE INDEX IF NOT EXISTS clientes_telefono_idx
  ON public.clientes (telefono)
  WHERE telefono IS NOT NULL;

CREATE INDEX IF NOT EXISTS tareas_cliente_vencimiento_idx
  ON public.tareas (cliente_id, fecha_vencimiento);

-- 4) Asegurar todas las tablas en la publicación de Supabase Realtime
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'conversaciones',
    'mensajes',
    'clientes',
    'pagos',
    'tareas',
    'pipeline_etapas',
    'respuestas_rapidas',
    'config_general'
  ] LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    WHEN undefined_table OR undefined_object THEN
      NULL;
    END;
  END LOOP;
END $$;

-- 5) Actualizar estadísticas del planificador (clave tras restaurar pg_dump)
ANALYZE public.clientes;
ANALYZE public.conversaciones;
ANALYZE public.mensajes;
ANALYZE public.pagos;
ANALYZE public.tareas;
ANALYZE public.pipeline_etapas;
ANALYZE public.respuestas_rapidas;
