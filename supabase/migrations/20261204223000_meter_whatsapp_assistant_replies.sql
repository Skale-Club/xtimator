CREATE TABLE public.whatsapp_reply_credit_holds (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  recipient_hash bytea NOT NULL,
  credits integer NOT NULL CHECK (credits BETWEEN 1 AND 100),
  signup_only boolean NOT NULL,
  state text NOT NULL CHECK (state IN ('held', 'sending', 'accepted', 'delivered', 'failed', 'rejected', 'expired')),
  wamid text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 hour'),
  previous_balance integer,
  balance_after integer,
  notified_at timestamptz
);
CREATE INDEX whatsapp_reply_credit_active_idx ON public.whatsapp_reply_credit_holds (company_id, expires_at)
  WHERE state IN ('held', 'sending', 'accepted');
CREATE INDEX whatsapp_reply_credit_notify_idx ON public.whatsapp_reply_credit_holds (created_at)
  WHERE state = 'delivered' AND notified_at IS NULL;
ALTER TABLE public.whatsapp_reply_credit_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_reply_credit_holds FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.whatsapp_reply_credit_holds TO service_role;

ALTER TABLE public.messaging_cost_events
  ADD COLUMN whatsapp_reply_hold_id uuid REFERENCES public.whatsapp_reply_credit_holds(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX messaging_cost_whatsapp_reply_hold_idx ON public.messaging_cost_events (whatsapp_reply_hold_id)
  WHERE whatsapp_reply_hold_id IS NOT NULL;

CREATE FUNCTION public.reserve_whatsapp_reply_credits(
  p_id uuid, p_company_id uuid, p_recipient text, p_credits integer, p_minimum integer, p_signup_only boolean
) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_debt integer;
  v_held bigint;
  v_live bigint;
  v_row public.whatsapp_reply_credit_holds%ROWTYPE;
  v_recipient bytea := sha256(convert_to(p_recipient, 'UTF8'));
BEGIN
  SELECT credit_debt INTO v_debt FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Company not found'; END IF;

  SELECT * INTO v_row FROM public.whatsapp_reply_credit_holds WHERE id = p_id;
  IF FOUND THEN
    IF v_row.company_id <> p_company_id OR v_row.recipient_hash <> v_recipient THEN
      RAISE EXCEPTION 'WhatsApp reply identity mismatch';
    END IF;
    IF v_row.expires_at <= now() AND v_row.state IN ('held', 'sending', 'accepted') THEN RETURN 'expired'; END IF;
    IF v_row.state <> 'rejected' THEN RETURN v_row.state; END IF;
    p_credits := v_row.credits;
    p_signup_only := v_row.signup_only;
  END IF;

  SELECT coalesce(sum(remaining), 0) INTO v_live FROM public.credit_lots
    WHERE company_id = p_company_id AND remaining > 0 AND (expires_at IS NULL OR expires_at > now())
      AND (NOT p_signup_only OR source = 'signup');
  SELECT coalesce(sum(credits), 0) INTO v_held FROM public.whatsapp_reply_credit_holds
    WHERE company_id = p_company_id AND expires_at > now() AND state IN ('held', 'sending', 'accepted');
  IF v_live - v_debt - v_held < p_credits + greatest(p_minimum, 0) THEN RETURN 'credits'; END IF;

  IF v_row.id IS NOT NULL THEN
    UPDATE public.whatsapp_reply_credit_holds SET state = 'held', expires_at = now() + interval '1 hour'
    WHERE id = p_id AND state = 'rejected';
  ELSE
    INSERT INTO public.whatsapp_reply_credit_holds (id, company_id, recipient_hash, credits, signup_only, state)
      VALUES (p_id, p_company_id, v_recipient, p_credits, p_signup_only, 'held');
  END IF;
  RETURN 'held';
END;
$$;

CREATE FUNCTION public.begin_whatsapp_reply_send(p_id uuid)
RETURNS TABLE(send_now boolean, provider_message_id text)
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.whatsapp_reply_credit_holds SET state = 'sending', expires_at = now() + interval '24 hours'
  WHERE id = p_id AND state = 'held' AND expires_at > now();
  IF FOUND THEN RETURN QUERY SELECT true, NULL::text; RETURN; END IF;
  RETURN QUERY SELECT false, wamid FROM public.whatsapp_reply_credit_holds
    WHERE id = p_id AND state IN ('accepted', 'delivered');
END;
$$;

CREATE FUNCTION public.finish_whatsapp_reply_credit(
  p_wamid text, p_hold_id uuid DEFAULT NULL, p_recipient text DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_hold public.whatsapp_reply_credit_holds%ROWTYPE;
  v_receipt public.whatsapp_provider_receipts%ROWTYPE;
  v_before integer;
  v_balance integer;
BEGIN
  PERFORM public.whatsapp_receipt_lock(p_wamid);
  SELECT * INTO v_hold FROM public.whatsapp_reply_credit_holds
    WHERE wamid = p_wamid OR (id = p_hold_id AND wamid IS NULL
      AND (p_recipient IS NULL OR recipient_hash = sha256(convert_to(p_recipient, 'UTF8'))))
    ORDER BY (wamid IS NOT NULL) DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR v_hold.state IN ('held', 'failed', 'rejected', 'delivered', 'expired') OR v_hold.expires_at <= now() THEN
    RETURN false;
  END IF;

  SELECT * INTO v_receipt FROM public.whatsapp_provider_receipts WHERE provider_message_id = p_wamid;
  IF v_receipt.status IS NOT NULL THEN
    INSERT INTO public.messaging_cost_events (
      company_id, channel, provider, provider_message_id, purpose, billable, market, status, whatsapp_reply_hold_id
    ) VALUES (
      v_hold.company_id, 'whatsapp', 'meta', p_wamid, 'bot_reply', true, v_receipt.market, 'sent', v_hold.id
    ) ON CONFLICT DO NOTHING;
  END IF;
  IF v_receipt.status = 'failed' THEN
    UPDATE public.whatsapp_reply_credit_holds SET state = 'failed', wamid = p_wamid WHERE id = v_hold.id;
    RETURN true;
  END IF;
  IF v_receipt.status IS NULL OR v_receipt.status = 'sent' THEN
    UPDATE public.whatsapp_reply_credit_holds SET state = 'accepted', wamid = p_wamid WHERE id = v_hold.id;
    RETURN true;
  END IF;

  SELECT credit_balance INTO v_before FROM public.companies WHERE id = v_hold.company_id FOR UPDATE;
  SELECT balance_after INTO v_balance FROM public.consume_credits(
    v_hold.company_id, v_hold.credits, 'messaging', p_wamid, NULL, NULL, 'whatsapp-reply:' || v_hold.id::text
  );
  UPDATE public.whatsapp_reply_credit_holds SET state = 'delivered', wamid = p_wamid,
    previous_balance = v_before, balance_after = v_balance WHERE id = v_hold.id;
  UPDATE public.messaging_cost_events SET debited_at = now()
    WHERE whatsapp_reply_hold_id = v_hold.id;
  RETURN true;
END;
$$;

CREATE FUNCTION public.settle_whatsapp_reply_from_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.finish_whatsapp_reply_credit(NEW.provider_message_id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER settle_whatsapp_reply_from_receipt
AFTER INSERT OR UPDATE ON public.whatsapp_provider_receipts
FOR EACH ROW EXECUTE FUNCTION public.settle_whatsapp_reply_from_receipt();

CREATE FUNCTION public.expire_whatsapp_reply_credits() RETURNS void
LANGUAGE sql SET search_path = '' AS $$
  UPDATE public.whatsapp_reply_credit_holds SET state = 'expired'
  WHERE id IN (
    SELECT id FROM public.whatsapp_reply_credit_holds
    WHERE expires_at <= now() AND state IN ('held', 'sending', 'accepted')
    ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  );
$$;

CREATE OR REPLACE FUNCTION public.claim_messaging_debit_batch(p_company_id uuid, p_batch_id uuid)
RETURNS TABLE (company_id uuid, debit_batch_id uuid, cost_usd numeric, row_count bigint)
LANGUAGE sql SET search_path = public, pg_temp AS $$
  WITH claimed AS (
    UPDATE public.messaging_cost_events AS cost
    SET debit_batch_id = p_batch_id
    WHERE cost.company_id = p_company_id AND cost.billable AND cost.cost_usd > 0
      AND cost.debited_at IS NULL AND cost.debit_batch_id IS NULL AND cost.whatsapp_reply_hold_id IS NULL
      AND (cost.channel <> 'whatsapp' OR cost.status = 'delivered')
    RETURNING cost.cost_usd
  )
  SELECT p_company_id, p_batch_id, sum(claimed.cost_usd), count(*)
  FROM claimed HAVING count(*) > 0;
$$;

CREATE OR REPLACE FUNCTION public.pending_messaging_debit_companies()
RETURNS TABLE (company_id uuid)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT cost.company_id FROM public.messaging_cost_events AS cost
  WHERE cost.company_id IS NOT NULL AND cost.billable AND cost.cost_usd > 0
    AND cost.debited_at IS NULL AND cost.debit_batch_id IS NULL AND cost.whatsapp_reply_hold_id IS NULL
    AND (cost.channel <> 'whatsapp' OR cost.status = 'delivered')
  GROUP BY cost.company_id ORDER BY min(cost.created_at), cost.company_id LIMIT 1000;
$$;

REVOKE ALL ON FUNCTION public.reserve_whatsapp_reply_credits(uuid, uuid, text, integer, integer, boolean),
  public.begin_whatsapp_reply_send(uuid), public.finish_whatsapp_reply_credit(text, uuid, text),
  public.expire_whatsapp_reply_credits(), public.settle_whatsapp_reply_from_receipt() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_whatsapp_reply_credits(uuid, uuid, text, integer, integer, boolean),
  public.begin_whatsapp_reply_send(uuid), public.finish_whatsapp_reply_credit(text, uuid, text),
  public.expire_whatsapp_reply_credits() TO service_role;
