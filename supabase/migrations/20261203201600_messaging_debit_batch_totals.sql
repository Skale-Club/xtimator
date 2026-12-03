-- Aggregate every claimed row inside PostgreSQL before the credit debit. A
-- PostgREST response cap can truncate the rows returned by an UPDATE, even
-- though the claim itself covered the complete batch.
CREATE FUNCTION public.claim_messaging_debit_batch(p_company_id uuid, p_batch_id uuid)
RETURNS TABLE (company_id uuid, debit_batch_id uuid, cost_usd numeric, row_count bigint)
LANGUAGE sql SET search_path = public, pg_temp AS $$
  WITH claimed AS (
    UPDATE public.messaging_cost_events AS cost
    SET debit_batch_id = p_batch_id
    WHERE cost.company_id = p_company_id AND cost.billable AND cost.cost_usd > 0
      AND cost.debited_at IS NULL AND cost.debit_batch_id IS NULL
      AND (cost.channel <> 'whatsapp' OR cost.status = 'delivered')
    RETURNING cost.cost_usd
  )
  SELECT p_company_id, p_batch_id, sum(claimed.cost_usd), count(*)
  FROM claimed HAVING count(*) > 0;
$$;

CREATE FUNCTION public.pending_messaging_debit_batches()
RETURNS TABLE (company_id uuid, debit_batch_id uuid, cost_usd numeric, row_count bigint)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT cost.company_id, cost.debit_batch_id, sum(cost.cost_usd), count(*)
  FROM public.messaging_cost_events AS cost
  WHERE cost.company_id IS NOT NULL AND cost.debit_batch_id IS NOT NULL AND cost.debited_at IS NULL
  GROUP BY cost.company_id, cost.debit_batch_id
  ORDER BY min(cost.created_at), cost.debit_batch_id
  LIMIT 1000;
$$;

CREATE FUNCTION public.pending_messaging_debit_companies()
RETURNS TABLE (company_id uuid)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT cost.company_id
  FROM public.messaging_cost_events AS cost
  WHERE cost.company_id IS NOT NULL AND cost.billable AND cost.cost_usd > 0
    AND cost.debited_at IS NULL AND cost.debit_batch_id IS NULL
    AND (cost.channel <> 'whatsapp' OR cost.status = 'delivered')
  GROUP BY cost.company_id
  ORDER BY min(cost.created_at), cost.company_id
  LIMIT 1000;
$$;

REVOKE ALL ON FUNCTION
  public.claim_messaging_debit_batch(uuid, uuid),
  public.pending_messaging_debit_batches(),
  public.pending_messaging_debit_companies()
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.claim_messaging_debit_batch(uuid, uuid),
  public.pending_messaging_debit_batches(),
  public.pending_messaging_debit_companies()
TO service_role;
