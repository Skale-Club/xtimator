-- Persist the first possible delivery attempt before calling Stripe. Keep
-- uncollectible invoices reserved until a confirmed Stripe void frees them.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS stripe_send_requested_at timestamptz;

CREATE OR REPLACE FUNCTION public.record_connect_invoice_send_request(
  p_invoice_id uuid, p_company_id uuid, p_requested_at timestamptz
)
RETURNS timestamptz LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.invoices
  SET stripe_send_requested_at = coalesce(stripe_send_requested_at, least(p_requested_at, now()))
  WHERE id = p_invoice_id AND company_id = p_company_id AND status = 'draft'
    AND stripe_invoice_id IS NOT NULL
  RETURNING stripe_send_requested_at;
$$;

REVOKE ALL ON FUNCTION public.record_connect_invoice_send_request(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_connect_invoice_send_request(uuid,uuid,timestamptz) TO service_role;

-- The estimate row serializes every invoice kind. Recalculate amounts against
-- current reservations and approved change orders while holding that lock.
CREATE OR REPLACE FUNCTION public.reserve_connect_invoice(p_row jsonb,p_deposit_cents integer,p_expected_total_cents integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e estimates; r invoices; factor integer; contract integer; billed integer; expected integer;
  co_total integer; separate_total integer; has_deposit boolean; k text:=p_row->>'kind';
BEGIN
  SELECT * INTO STRICT e FROM estimates WHERE id=(p_row->>'estimate_id')::uuid FOR UPDATE;
  IF e.company_id<>(p_row->>'company_id')::uuid OR e.is_current IS NOT TRUE THEN RAISE EXCEPTION 'Invalid contract'; END IF;
  factor:=CASE WHEN upper(coalesce(e.currency_code,'USD'))='JPY' THEN 1 ELSE 100 END;
  IF round(e.total*factor)::integer<>p_expected_total_cents THEN RAISE EXCEPTION 'Contract changed, please retry' USING ERRCODE='40001'; END IF;
  SELECT * INTO r FROM invoices WHERE estimate_id=e.id AND status='draft' AND kind=k
    AND change_order_id IS NOT DISTINCT FROM (p_row->>'change_order_id')::uuid ORDER BY created_at LIMIT 1;
  IF FOUND THEN RETURN to_jsonb(r); END IF;
  IF EXISTS(SELECT 1 FROM invoices WHERE estimate_id=e.id AND status <> 'void'
    AND (kind=k AND change_order_id IS NOT DISTINCT FROM (p_row->>'change_order_id')::uuid OR k='full')) THEN
    RAISE EXCEPTION 'An invoice already exists for this contract';
  END IF;
  SELECT coalesce(sum(round(total*factor)),0)::integer INTO co_total FROM change_orders
    WHERE estimate_id=e.id AND client_response='accepted' AND e.client_response='accepted';
  contract:=p_expected_total_cents+co_total;
  SELECT coalesce(sum(amount_cents),0)::integer,bool_or(kind='deposit') INTO billed,has_deposit
    FROM invoices WHERE estimate_id=e.id AND status <> 'void';
  SELECT coalesce(sum(round(co.total*factor)),0)::integer INTO separate_total FROM change_orders co
    WHERE co.estimate_id=e.id AND co.client_response='accepted' AND e.client_response='accepted'
      AND EXISTS(SELECT 1 FROM invoices i WHERE i.change_order_id=co.id AND i.status <> 'void');
  expected:=CASE k WHEN 'full' THEN contract WHEN 'deposit' THEN p_deposit_cents
    WHEN 'balance' THEN CASE WHEN coalesce(has_deposit,false) THEN contract-billed ELSE contract-p_deposit_cents-separate_total END
    WHEN 'change_order' THEN (SELECT round(total*factor)::integer FROM change_orders
      WHERE id=(p_row->>'change_order_id')::uuid AND estimate_id=e.id AND client_response='accepted' AND e.client_response='accepted') END;
  IF expected IS NULL OR expected<=0 OR expected<>(p_row->>'amount_cents')::integer OR billed+expected>contract THEN
    RAISE EXCEPTION 'Contract invoicing changed, please retry' USING ERRCODE='40001';
  END IF;
  INSERT INTO invoices(id,estimate_id,company_id,kind,change_order_id,amount_cents,currency_code,project_name,description,status,stripe_account_id,stripe_issue_request)
    VALUES((p_row->>'id')::uuid,e.id,e.company_id,k,(p_row->>'change_order_id')::uuid,expected,
      p_row->>'currency_code',p_row->>'project_name',p_row->>'description','draft',p_row->>'stripe_account_id',p_row->'stripe_issue_request')
    RETURNING * INTO r;
  RETURN to_jsonb(r);
END $$;

-- Historical replacements can coexist with an old uncollectible invoice.
-- A late payment on the old invoice must still be recorded. The estimate-row
-- lock in reserve_connect_invoice serializes and rejects new overlaps.
DROP INDEX IF EXISTS public.idx_invoices_one_live_per_change_order;

NOTIFY pgrst,'reload schema';
