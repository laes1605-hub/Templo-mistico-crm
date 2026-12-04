-- ============================================================================
-- PAGOS POR DEFECTO: PYG · TASA 0.52 · TRANSFERENCIA
-- ----------------------------------------------------------------------------
-- Los cobros nuevos salen por defecto en guaraníes (PYG), con tasa 0.52 COP
-- por 1 PYG y método «Transferencia».
--
-- La app ya usa esos valores en el formulario, pero la configuración GUARDADA
-- en la base manda sobre los defaults del código (cargarConfigDivisas lee
-- config_general y config_divisas). Esta migración actualiza esa configuración
-- y los defaults de la tabla pagos:
--
--   · config_general.tasa_pyg_cop      → '0.52'
--   · config_divisas (PYG).tasa_a_cop  → 0.52
--   · pagos.moneda       DEFAULT 'PYG'
--   · pagos.metodo_pago  DEFAULT 'Transferencia'
--
-- NO toca los pagos ya registrados: cada pago conserva la moneda, tasa y
-- método con los que se creó. Los defaults de columna solo aplican a
-- inserciones nuevas que no especifiquen esos campos.
--
-- Idempotente: se puede correr las veces que haga falta.
-- Ejecutar en Supabase → SQL Editor → New query → Run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Tasa PYG → COP por defecto en config_general
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.config_general') IS NOT NULL THEN
    INSERT INTO public.config_general (clave, valor, descripcion)
    VALUES ('tasa_pyg_cop', '0.52', 'Tasa de conversión PYG a COP')
    ON CONFLICT (clave) DO UPDATE
      SET valor = EXCLUDED.valor,
          actualizado_en = now();
  ELSE
    RAISE NOTICE 'config_general no existe: falta correr 20260825000001_fix_all.sql';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2) Tasa PYG en config_divisas (la app la lee después de config_general,
--    así que también debe quedar en 0.52)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.config_divisas') IS NOT NULL THEN
    INSERT INTO public.config_divisas (codigo, nombre, tasa_a_cop, simbolo)
    VALUES ('PYG', 'Guaraní Paraguayo', 0.52, '₲')
    ON CONFLICT (codigo) DO UPDATE
      SET tasa_a_cop = EXCLUDED.tasa_a_cop,
          actualizado_en = now();
  ELSE
    RAISE NOTICE 'config_divisas no existe: falta correr 20260825000001_fix_all.sql';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3) Defaults de la tabla pagos: moneda PYG y método Transferencia
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pagos' AND column_name = 'moneda'
  ) THEN
    ALTER TABLE public.pagos ALTER COLUMN moneda SET DEFAULT 'PYG';
    COMMENT ON COLUMN public.pagos.moneda IS 'Divisa original: COP, PYG, USD, EUR, etc. Por defecto PYG';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pagos' AND column_name = 'metodo_pago'
  ) THEN
    ALTER TABLE public.pagos ALTER COLUMN metodo_pago SET DEFAULT 'Transferencia';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'pagos' AND column_name = 'tasa_cambio'
  ) THEN
    COMMENT ON COLUMN public.pagos.tasa_cambio IS 'Tasa de cambio usada: ej 0.52 COP por 1 PYG, 4100 COP por 1 USD';
  END IF;
END $$;

-- Comprobación rápida (opcional):
--   SELECT clave, valor FROM public.config_general WHERE clave = 'tasa_pyg_cop';
--   SELECT codigo, tasa_a_cop FROM public.config_divisas WHERE codigo = 'PYG';
--   SELECT column_name, column_default FROM information_schema.columns
--    WHERE table_schema='public' AND table_name='pagos'
--      AND column_name IN ('moneda','metodo_pago');
