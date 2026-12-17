-- Fix: Cuando Luna (agente IA) responde, las conversaciones con mensajes
-- pendientes del cliente NO deben desaparecer de "Por leer".
--
-- Causas resueltas en BD:
-- 1. `sincronizar_no_leidos()` ejecutaba un UPDATE sin cláusula WHERE, lo cual
--    falla si `pg-safeupdate` está activo y disparaba el respaldo antiguo en el
--    webhook/sync que ponía `no_leidos = 0` al llegar un mensaje saliente.
-- 2. Si el reloj del VPS de Contabo está unos segundos atrasado respecto a
--    `ultimo_leido_en`, recalcular con `creado_en > ultimo_leido_en` podía
--    pisar a 0 un mensaje entrante recién contado por el trigger.
--    `sincronizar_no_leidos()` ahora usa GREATEST y sólo suma faltantes;
--    únicamente `marcar_leido()` limpia `no_leidos = 0` cuando el operador abre el chat.

CREATE OR REPLACE FUNCTION public.sincronizar_no_leidos()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Asegurar que todas las filas del mismo cliente compartan la marca más reciente
  WITH max_leido AS (
    SELECT cliente_id, max(ultimo_leido_en) AS max_leido
    FROM public.conversaciones
    WHERE cliente_id IS NOT NULL
    GROUP BY cliente_id
    HAVING count(*) > 1
  )
  UPDATE public.conversaciones c
     SET ultimo_leido_en = ml.max_leido
    FROM max_leido ml
   WHERE c.cliente_id = ml.cliente_id
     AND c.ultimo_leido_en IS DISTINCT FROM ml.max_leido;

  -- Sumar mensajes entrantes pendientes sin reducir ni borrar contadores activos
  -- (incluye WHERE explícito para compatibilidad con pg-safeupdate).
  WITH pendientes AS (
    SELECT
      c.id,
      GREATEST(
        COALESCE(c.no_leidos, 0),
        (
          SELECT count(*)::int
          FROM public.mensajes m
          WHERE m.conversacion_id = c.id
            AND COALESCE(m.tipo, '') <> 'enviado'
            AND m.creado_en > COALESCE(c.ultimo_leido_en, '1970-01-01'::timestamptz)
        )
      ) AS nuevo_no_leidos
    FROM public.conversaciones c
  )
  UPDATE public.conversaciones c
     SET no_leidos = p.nuevo_no_leidos
    FROM pendientes p
   WHERE c.id = p.id
     AND COALESCE(c.no_leidos, 0) < p.nuevo_no_leidos;
END $$;

GRANT EXECUTE ON FUNCTION public.sincronizar_no_leidos() TO anon, authenticated;
