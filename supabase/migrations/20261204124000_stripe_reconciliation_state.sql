-- Internal checkpoint and last completed report for the provider comparison.
CREATE TABLE IF NOT EXISTS public.stripe_reconciliation_state (
  environment text PRIMARY KEY CHECK (environment IN ('live', 'test')),
  scanned_through timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  discrepancies jsonb NOT NULL DEFAULT '[]'::jsonb
);

ALTER TABLE public.stripe_reconciliation_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stripe_reconciliation_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.stripe_reconciliation_state TO service_role;
NOTIFY pgrst, 'reload schema';
