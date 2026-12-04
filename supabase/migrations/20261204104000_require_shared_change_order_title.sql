-- Keep incomplete drafts and historical records readable. Require a title
-- when activating a link or saving editable content after first share.
CREATE OR REPLACE FUNCTION public.require_shared_change_order_title()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.sent_at IS NOT NULL AND NEW.title !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'change_order_title_required' USING ERRCODE = 'P0028';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_change_orders_require_shared_title
  BEFORE UPDATE OF title, sent_at ON public.change_orders
  FOR EACH ROW EXECUTE FUNCTION public.require_shared_change_order_title();
