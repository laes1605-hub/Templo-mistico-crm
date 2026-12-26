-- ============================================================================
-- GÉNERO DEL CLIENTE (HOMBRE / MUJER) + AUDIOS DIARIOS EN SEGUIMIENTO (6 DÍAS)
-- ----------------------------------------------------------------------------
-- Cada género ('hombre' y 'mujer') tiene 5 slots de audio propios (1..5).
-- Ejecutar en Supabase → SQL Editor → New query → Run.
-- Es 100% idempotente (tanto en instalación nueva como si ya se había corrido antes).
-- ============================================================================

-- 1. Columnas nuevas en `public.clientes`
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'clientes' AND column_name = 'genero'
  ) THEN
    ALTER TABLE public.clientes ADD COLUMN genero text DEFAULT NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'clientes' AND column_name = 'seguimiento_desde'
  ) THEN
    ALTER TABLE public.clientes ADD COLUMN seguimiento_desde timestamptz DEFAULT NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'clientes' AND column_name = 'seguimiento_saludo_enviado_en'
  ) THEN
    ALTER TABLE public.clientes ADD COLUMN seguimiento_saludo_enviado_en timestamptz DEFAULT NULL;
  END IF;
END $$;

-- Check constraint idempotente para genero ('hombre' | 'mujer' | NULL)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'clientes_genero_check'
      AND conrelid = 'public.clientes'::regclass
  ) THEN
    ALTER TABLE public.clientes
      ADD CONSTRAINT clientes_genero_check
      CHECK (genero IS NULL OR genero IN ('hombre', 'mujer'));
  END IF;
END $$;

-- Inicializar seguimiento_desde para clientes que ya estaban en seguimiento
UPDATE public.clientes
   SET seguimiento_desde = now()
 WHERE en_seguimiento = true
   AND seguimiento_desde IS NULL;

CREATE INDEX IF NOT EXISTS idx_clientes_en_seguimiento_true
  ON public.clientes (en_seguimiento)
  WHERE en_seguimiento = true;

-- 2. Tabla `public.seguimiento_audios` (5 audios para 'hombre' y 5 audios para 'mujer')
CREATE TABLE IF NOT EXISTS public.seguimiento_audios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  genero text NOT NULL DEFAULT 'hombre' CHECK (genero IN ('hombre', 'mujer')),
  slot integer NOT NULL CHECK (slot BETWEEN 1 AND 5),
  titulo text NOT NULL DEFAULT '',
  url text NOT NULL,
  mime text NOT NULL DEFAULT 'audio/ogg',
  hash_bytes text,
  activo boolean NOT NULL DEFAULT true,
  creado_en timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT seguimiento_audios_genero_slot_key UNIQUE (genero, slot)
);

-- Si la tabla ya existía sin `genero` (de una versión anterior de esta migración), actualizarla idempotente:
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'seguimiento_audios' AND column_name = 'genero'
  ) THEN
    ALTER TABLE public.seguimiento_audios ADD COLUMN genero text NOT NULL DEFAULT 'hombre';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'seguimiento_audios_genero_check'
      AND conrelid = 'public.seguimiento_audios'::regclass
  ) THEN
    ALTER TABLE public.seguimiento_audios
      ADD CONSTRAINT seguimiento_audios_genero_check
      CHECK (genero IN ('hombre', 'mujer'));
  END IF;

  -- Quitar el UNIQUE antiguo solo sobre `slot` si existe
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'seguimiento_audios_slot_key'
      AND conrelid = 'public.seguimiento_audios'::regclass
  ) THEN
    ALTER TABLE public.seguimiento_audios DROP CONSTRAINT seguimiento_audios_slot_key;
  END IF;

  -- Crear el UNIQUE compuesto sobre (genero, slot)
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'seguimiento_audios_genero_slot_key'
      AND conrelid = 'public.seguimiento_audios'::regclass
  ) THEN
    ALTER TABLE public.seguimiento_audios
      ADD CONSTRAINT seguimiento_audios_genero_slot_key UNIQUE (genero, slot);
  END IF;
END $$;

GRANT ALL ON TABLE public.seguimiento_audios TO anon, authenticated, service_role;

ALTER TABLE public.seguimiento_audios ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Permitir lectura seguimiento_audios" ON public.seguimiento_audios;
CREATE POLICY "Permitir lectura seguimiento_audios"
  ON public.seguimiento_audios FOR SELECT
  TO anon, authenticated, service_role
  USING (true);

DROP POLICY IF EXISTS "Permitir escritura seguimiento_audios" ON public.seguimiento_audios;
CREATE POLICY "Permitir escritura seguimiento_audios"
  ON public.seguimiento_audios FOR ALL
  TO anon, authenticated, service_role
  USING (true)
  WITH CHECK (true);

-- Incluir en Realtime si la publicación existe
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'seguimiento_audios'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.seguimiento_audios;
    END IF;
  END IF;
END $$;

-- 3. Claves iniciales en `config_general` (sin pisar valores existentes)
INSERT INTO public.config_general (clave, valor)
VALUES ('seguimiento_audio_activo', 'true')
ON CONFLICT (clave) DO NOTHING;
