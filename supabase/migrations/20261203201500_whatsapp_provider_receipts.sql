-- Match authenticated Meta receipts to the inbox and cost ledger in either order.
-- Keep only the status, time, market and pricing needed for reconciliation.
CREATE TABLE public.whatsapp_provider_receipts (
  provider_message_id text PRIMARY KEY CHECK (length(provider_message_id) BETWEEN 1 AND 512),
  status text NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  first_received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  market text,
  category text,
  free boolean,
  rates jsonb,
  error_message text
);

CREATE INDEX whatsapp_provider_receipts_age ON public.whatsapp_provider_receipts (first_received_at);
ALTER TABLE public.whatsapp_provider_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_provider_receipts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.whatsapp_provider_receipts TO service_role;

CREATE FUNCTION public.whatsapp_receipt_lock(p_message_id text) RETURNS void
LANGUAGE sql SET search_path = public, pg_temp AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('whatsapp-provider-receipt:' || p_message_id, 0));
$$;

CREATE FUNCTION public.whatsapp_receipt_inbox_status(p_current text, p_receipt text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN p_current = 'sent' AND p_receipt IN ('delivered', 'read', 'failed') THEN p_receipt
    WHEN p_current = 'delivered' AND p_receipt = 'read' THEN p_receipt
    ELSE p_current
  END;
$$;

CREATE FUNCTION public.whatsapp_receipt_cost(
  p_cost public.messaging_cost_events,
  p_receipt public.whatsapp_provider_receipts
) RETURNS public.messaging_cost_events
LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE
  v_category text;
  v_market text;
BEGIN
  IF p_cost.status <> 'sent' THEN
    RETURN p_cost;
  END IF;

  v_category := coalesce(p_receipt.category, p_cost.category);
  IF p_receipt.status = 'failed' THEN
    p_cost.status := 'failed';
    p_cost.cost_usd := 0;
    p_cost.category := v_category;
  ELSIF p_receipt.delivered_at IS NOT NULL THEN
    v_market := coalesce(p_receipt.market, p_cost.market, 'default');
    p_cost.cost_usd := CASE WHEN p_receipt.free IS TRUE THEN 0 ELSE coalesce(
      (p_receipt.rates #>> ARRAY[v_market, coalesce(v_category, 'service')])::numeric,
      (p_receipt.rates #>> ARRAY['default', coalesce(v_category, 'service')])::numeric,
      (p_receipt.rates #>> ARRAY['default', 'service'])::numeric
    ) END;
    IF p_cost.cost_usd IS NOT NULL THEN
      p_cost.status := 'delivered';
      p_cost.delivered_at := p_receipt.delivered_at;
      p_cost.market := v_market;
      p_cost.category := v_category;
    END IF;
  ELSIF p_cost.category IS NULL THEN
    p_cost.category := v_category;
  END IF;
  RETURN p_cost;
END;
$$;

CREATE FUNCTION public.whatsapp_apply_provider_receipt(
  p_message_id text,
  p_status text,
  p_delivered_at timestamptz,
  p_market text,
  p_category text,
  p_free boolean,
  p_rates jsonb,
  p_error_message text
) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_receipt public.whatsapp_provider_receipts%ROWTYPE;
  v_cost public.messaging_cost_events%ROWTYPE;
  v_updated_cost public.messaging_cost_events%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_receipt_lock(p_message_id);

  INSERT INTO public.whatsapp_provider_receipts AS receipt (
    provider_message_id, status, delivered_at, market, category, free, rates, error_message
  ) VALUES (
    p_message_id, p_status, p_delivered_at, p_market, p_category, p_free, p_rates, p_error_message
  )
  ON CONFLICT (provider_message_id) DO UPDATE SET
    status = public.whatsapp_receipt_inbox_status(receipt.status, excluded.status),
    delivered_at = CASE WHEN receipt.status = 'failed' THEN NULL
      ELSE coalesce(receipt.delivered_at, excluded.delivered_at) END,
    market = CASE WHEN receipt.delivered_at IS NULL AND receipt.status <> 'failed'
      THEN coalesce(excluded.market, receipt.market) ELSE receipt.market END,
    category = CASE WHEN receipt.delivered_at IS NULL AND receipt.status <> 'failed'
      THEN coalesce(excluded.category, receipt.category) ELSE receipt.category END,
    free = CASE WHEN receipt.delivered_at IS NULL AND receipt.status <> 'failed'
      THEN coalesce(excluded.free, receipt.free) ELSE receipt.free END,
    rates = coalesce(receipt.rates, excluded.rates),
    error_message = CASE WHEN receipt.status = 'sent' AND excluded.status = 'failed'
      THEN excluded.error_message ELSE receipt.error_message END
  RETURNING * INTO v_receipt;

  UPDATE public.whatsapp_messages AS msg
    SET status = v_receipt.status,
        error_message = CASE WHEN v_receipt.status = 'failed' THEN v_receipt.error_message ELSE msg.error_message END
    WHERE msg.wa_message_id = p_message_id AND msg.direction = 'outbound'
      AND public.whatsapp_receipt_inbox_status(msg.status, v_receipt.status) <> msg.status;

  SELECT * INTO v_cost FROM public.messaging_cost_events
    WHERE provider = 'meta' AND channel = 'whatsapp' AND provider_message_id = p_message_id AND status = 'sent';
  IF FOUND THEN
    v_updated_cost := public.whatsapp_receipt_cost(v_cost, v_receipt);
    IF v_updated_cost IS DISTINCT FROM v_cost THEN
      UPDATE public.messaging_cost_events
        SET status = v_updated_cost.status, cost_usd = v_updated_cost.cost_usd,
            delivered_at = v_updated_cost.delivered_at, category = v_updated_cost.category, market = v_updated_cost.market
        WHERE id = v_cost.id AND status = 'sent';
    END IF;
  END IF;
END;
$$;

-- The shared advisory lock closes the race where neither transaction can see
-- the other's insert yet. Both triggers read the receipt after taking the lock.
CREATE FUNCTION public.whatsapp_reconcile_cost_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_receipt public.whatsapp_provider_receipts%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_receipt_lock(NEW.provider_message_id);
  SELECT * INTO v_receipt FROM public.whatsapp_provider_receipts WHERE provider_message_id = NEW.provider_message_id;
  IF FOUND THEN
    NEW := public.whatsapp_receipt_cost(NEW, v_receipt);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER whatsapp_reconcile_cost_insert
BEFORE INSERT ON public.messaging_cost_events FOR EACH ROW
WHEN (NEW.provider = 'meta' AND NEW.channel = 'whatsapp' AND NEW.provider_message_id IS NOT NULL)
EXECUTE FUNCTION public.whatsapp_reconcile_cost_insert();

CREATE FUNCTION public.whatsapp_reconcile_inbox_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_receipt public.whatsapp_provider_receipts%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_receipt_lock(NEW.wa_message_id);
  SELECT * INTO v_receipt FROM public.whatsapp_provider_receipts WHERE provider_message_id = NEW.wa_message_id;
  IF FOUND THEN
    NEW.status := public.whatsapp_receipt_inbox_status(NEW.status, v_receipt.status);
    IF NEW.status = 'failed' THEN
      NEW.error_message := v_receipt.error_message;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER whatsapp_reconcile_inbox_insert
BEFORE INSERT ON public.whatsapp_messages FOR EACH ROW
WHEN (NEW.direction = 'outbound' AND NEW.wa_message_id IS NOT NULL AND NEW.status = 'sent')
EXECUTE FUNCTION public.whatsapp_reconcile_inbox_insert();

CREATE FUNCTION public.whatsapp_pending_provider_receipts(p_limit integer)
RETURNS TABLE (reference text, received_at timestamptz, reason text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT left(encode(sha256(convert_to(receipt.provider_message_id, 'UTF8')), 'hex'), 12), receipt.first_received_at,
    CASE WHEN cost.id IS NULL THEN 'missing_send' ELSE 'awaiting_pricing' END
  FROM public.whatsapp_provider_receipts AS receipt
  LEFT JOIN public.messaging_cost_events AS cost
    ON cost.provider = 'meta' AND cost.channel = 'whatsapp' AND cost.provider_message_id = receipt.provider_message_id
  WHERE receipt.first_received_at < now() - interval '10 minutes'
    AND (cost.id IS NULL OR (receipt.status IN ('delivered', 'read', 'failed') AND cost.status = 'sent'))
  ORDER BY receipt.first_received_at
  LIMIT greatest(1, least(coalesce(p_limit, 10), 100));
$$;

CREATE FUNCTION public.whatsapp_expire_provider_receipts() RETURNS void
LANGUAGE sql SET search_path = public, pg_temp AS $$
  DELETE FROM public.whatsapp_provider_receipts
  WHERE provider_message_id IN (
    SELECT provider_message_id FROM public.whatsapp_provider_receipts
    WHERE first_received_at < now() - interval '7 days'
    ORDER BY first_received_at
    LIMIT 1000
  );
$$;

REVOKE ALL ON FUNCTION
  public.whatsapp_receipt_lock(text),
  public.whatsapp_receipt_inbox_status(text, text),
  public.whatsapp_receipt_cost(public.messaging_cost_events, public.whatsapp_provider_receipts),
  public.whatsapp_reconcile_cost_insert(),
  public.whatsapp_reconcile_inbox_insert(),
  public.whatsapp_apply_provider_receipt(text, text, timestamptz, text, text, boolean, jsonb, text),
  public.whatsapp_pending_provider_receipts(integer),
  public.whatsapp_expire_provider_receipts()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.whatsapp_receipt_lock(text),
  public.whatsapp_receipt_inbox_status(text, text),
  public.whatsapp_receipt_cost(public.messaging_cost_events, public.whatsapp_provider_receipts),
  public.whatsapp_reconcile_cost_insert(),
  public.whatsapp_reconcile_inbox_insert(),
  public.whatsapp_apply_provider_receipt(text, text, timestamptz, text, text, boolean, jsonb, text),
  public.whatsapp_pending_provider_receipts(integer),
  public.whatsapp_expire_provider_receipts()
TO service_role;
