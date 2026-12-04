-- The application checks Stripe read-only first. Serialize the self-service
-- erasure with billing reservations, and verify all companies before deleting.
CREATE OR REPLACE FUNCTION public.erase_owned_companies_after_billing_check(
  p_user_id uuid,
  p_checked_company_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  company record;
  checked_id uuid;
  owned_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  FOR company IN
    SELECT id, stripe_subscription_id, stripe_subscription_status
      FROM public.companies
      WHERE user_id = p_user_id
      ORDER BY id
      FOR UPDATE
  LOOP
    owned_ids := array_append(owned_ids, company.id);

    IF company.stripe_subscription_id IS NOT NULL
      AND coalesce(company.stripe_subscription_status, '') NOT IN ('canceled', 'incomplete_expired')
    THEN
      RAISE EXCEPTION 'Company has a live subscription' USING ERRCODE = 'P0042';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.billing_operations
        WHERE billing_operations.company_id = company.id AND status IN ('pending', 'checkout')
    ) THEN
      RAISE EXCEPTION 'Company has a pending payment' USING ERRCODE = 'P0041';
    END IF;
  END LOOP;

  IF p_checked_company_ids IS NULL OR
    NOT (owned_ids @> p_checked_company_ids AND p_checked_company_ids @> owned_ids)
  THEN
    RAISE EXCEPTION 'Account ownership changed during billing verification';
  END IF;

  FOREACH checked_id IN ARRAY owned_ids
  LOOP
    PERFORM public.erase_company_for_compliance(checked_id);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.erase_owned_companies_after_billing_check(uuid, uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erase_owned_companies_after_billing_check(uuid, uuid[])
  TO service_role;
