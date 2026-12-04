-- Store a delivery watermark per payment and recipient role. Do not retain
-- recipients, message bodies or share URLs in the delivery ledger.
CREATE TABLE public.connect_payment_receipts (
  delivery_key text PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  payload_hash text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  provider_message_id text,
  CONSTRAINT connect_payment_receipt_sent CHECK ((sent_at IS NULL) = (provider_message_id IS NULL))
);

ALTER TABLE public.connect_payment_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.connect_payment_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.connect_payment_receipts TO service_role;
CREATE INDEX connect_payment_receipts_company_id ON public.connect_payment_receipts(company_id);
NOTIFY pgrst, 'reload schema';
