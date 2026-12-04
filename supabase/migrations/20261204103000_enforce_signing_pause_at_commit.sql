-- Apply signing switches at the write boundary as well as on the public
-- page and API. A pause can race a request that is still preparing photos.
CREATE FUNCTION public.enforce_company_signature_switches()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  active boolean;
BEGIN
  SELECT digital_signature_allowed AND digital_signature_enabled INTO active
    FROM public.companies WHERE id = NEW.company_id FOR SHARE;
  IF active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'digital_signature_disabled' USING ERRCODE = 'P0027';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_company_signature_switches() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_estimate_signatures_company_switches BEFORE INSERT ON public.estimate_signatures
  FOR EACH ROW EXECUTE FUNCTION public.enforce_company_signature_switches();
CREATE TRIGGER trg_change_order_signatures_company_switches BEFORE INSERT ON public.change_order_signatures
  FOR EACH ROW EXECUTE FUNCTION public.enforce_company_signature_switches();
