-- Store the IANA zone with each offer. Existing estimates used the Eastern
-- calendar to calculate valid_until. Keep that rule for legacy rows and as
-- the default for new rows with no explicit issuing zone.
ALTER TABLE public.estimates ADD COLUMN IF NOT EXISTS valid_until_time_zone text
  NOT NULL DEFAULT 'America/New_York';

COMMENT ON COLUMN public.estimates.valid_until_time_zone IS
  'Issuing IANA calendar zone for valid_until, independent of the viewer and the public link expiry.';

ALTER TABLE public.estimates DROP CONSTRAINT IF EXISTS estimates_valid_until_time_zone;
ALTER TABLE public.estimates ADD CONSTRAINT estimates_valid_until_time_zone CHECK (
  (valid_until_time_zone = 'UTC' OR valid_until_time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+.-]+)+$')
  AND timezone(valid_until_time_zone, TIMESTAMPTZ '2026-01-01 12:00:00+00') IS NOT NULL
);

CREATE OR REPLACE FUNCTION public.enforce_estimate_offer_expiry()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deadline date;
  issuing_zone text;
BEGIN
  -- sign_estimate_atomic takes FOR UPDATE on this row before inserting the
  -- signature. FOR SHARE also keeps the deadline stable for other writers.
  SELECT valid_until, valid_until_time_zone INTO deadline, issuing_zone
  FROM public.estimates WHERE id = NEW.estimate_id FOR SHARE;

  -- Sample after the row lock since a waiting transaction may cross midnight.
  IF deadline IS NOT NULL AND (clock_timestamp() AT TIME ZONE issuing_zone)::date > deadline THEN
    RAISE EXCEPTION 'offer_expired' USING ERRCODE = 'P0024';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_estimate_offer_expiry() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_estimate_signatures_offer_expiry ON public.estimate_signatures;
CREATE TRIGGER trg_estimate_signatures_offer_expiry
  BEFORE INSERT ON public.estimate_signatures
  FOR EACH ROW EXECUTE FUNCTION public.enforce_estimate_offer_expiry();
