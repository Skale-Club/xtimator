ALTER TABLE public.processed_stripe_events
  ADD COLUMN IF NOT EXISTS stripe_livemode boolean,
  ADD COLUMN IF NOT EXISTS stripe_event_type text,
  ADD COLUMN IF NOT EXISTS stripe_created_at timestamptz;

CREATE OR REPLACE FUNCTION public.claim_verified_stripe_event(
  p_event_id text, p_account_id text, p_livemode boolean, p_event_type text, p_created_at timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE claim jsonb;
BEGIN
  claim := public.claim_stripe_event(p_event_id, p_account_id);
  UPDATE public.processed_stripe_events
    SET stripe_livemode = p_livemode, stripe_event_type = p_event_type, stripe_created_at = p_created_at
    WHERE event_id = p_event_id AND stripe_livemode IS NULL;
  IF NOT EXISTS (
    SELECT 1 FROM public.processed_stripe_events
      WHERE event_id = p_event_id AND stripe_livemode IS NOT DISTINCT FROM p_livemode
      AND stripe_account_id IS NOT DISTINCT FROM p_account_id
  ) THEN
    RAISE EXCEPTION 'Stripe event scope mismatch';
  END IF;
  RETURN claim;
END $$;

REVOKE ALL ON FUNCTION public.claim_verified_stripe_event(text,text,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_verified_stripe_event(text,text,boolean,text,timestamptz) TO service_role;
NOTIFY pgrst, 'reload schema';
