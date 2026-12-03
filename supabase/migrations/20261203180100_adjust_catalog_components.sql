CREATE OR REPLACE FUNCTION public.adjust_price_book_folder(
  p_company_id uuid,
  p_folder_id uuid,
  p_percent numeric
)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_factor numeric;
  v_updated integer;
BEGIN
  IF p_percent IS NULL OR p_percent < -100 OR p_percent > 500 THEN
    RAISE EXCEPTION 'invalid_price_adjustment';
  END IF;
  v_factor := 1 + p_percent / 100;

  WITH updated AS (
    UPDATE public.company_price_book AS item
    SET unit_price = round(
          CASE pricing_type
            WHEN 'area_based' THEN coalesce(minimum_price, 0)
            WHEN 'base_plus_addons' THEN coalesce(base_price, unit_price)
            ELSE unit_price
          END * v_factor, 2),
        price_per_unit = round(price_per_unit * v_factor, 2),
        minimum_price = round(minimum_price * v_factor, 2),
        base_price = CASE WHEN pricing_type = 'base_plus_addons'
          THEN round(coalesce(base_price, unit_price) * v_factor, 2) ELSE base_price END,
        area_sizes = CASE WHEN jsonb_typeof(area_sizes) = 'array' THEN (
          SELECT coalesce(jsonb_agg(
            CASE WHEN jsonb_typeof(size->'price') = 'number'
              THEN jsonb_set(size, '{price}', to_jsonb(round((size->>'price')::numeric * v_factor, 2)))
              ELSE size END ORDER BY ordinal
          ), '[]'::jsonb)
          FROM jsonb_array_elements(item.area_sizes) WITH ORDINALITY AS sizes(size, ordinal)
        ) ELSE area_sizes END
    WHERE company_id = p_company_id
      AND folder_id IS NOT DISTINCT FROM p_folder_id
      AND deleted_at IS NULL
    RETURNING id, pricing_type
  ), adjusted_options AS (
    UPDATE public.price_book_item_options AS opt
    SET price = round(opt.price * v_factor, 2)
    FROM updated
    WHERE opt.item_id = updated.id
      AND opt.company_id = p_company_id
      AND updated.pricing_type = 'base_plus_addons'
  )
  SELECT count(*)::integer INTO v_updated FROM updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_price_book_folder(uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adjust_price_book_folder(uuid, uuid, numeric) TO authenticated;
