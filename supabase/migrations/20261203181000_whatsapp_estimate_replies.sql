CREATE TABLE public.whatsapp_estimate_replies (
  attempt_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  body_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('dispatching', 'sent', 'unverified')),
  provider_message_id text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.whatsapp_estimate_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_estimate_replies FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_estimate_replies TO service_role;
