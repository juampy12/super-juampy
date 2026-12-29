-- Reversión de la fase 7B (base): quita el índice de PLU único. No modifica datos.
DROP INDEX IF EXISTS public.products_plu_activo_unico;
