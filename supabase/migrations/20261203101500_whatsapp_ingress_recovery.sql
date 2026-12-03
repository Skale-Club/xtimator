-- Retry state retains payloads temporarily and releases the per-phone batch lane.
ALTER TABLE public.whatsapp_webhook_inbox DROP CONSTRAINT whatsapp_webhook_inbox_state_check;
ALTER TABLE public.whatsapp_webhook_inbox ADD CONSTRAINT whatsapp_webhook_inbox_state_check
  CHECK (state IN ('pending', 'processing', 'complete', 'failed'));
ALTER TABLE public.whatsapp_ingress_batches DROP CONSTRAINT whatsapp_ingress_batches_state_check;
ALTER TABLE public.whatsapp_ingress_batches ADD CONSTRAINT whatsapp_ingress_batches_state_check
  CHECK (state IN ('pending', 'processing', 'complete', 'revoked', 'failed'));

DROP INDEX public.whatsapp_webhook_inbox_pending;
CREATE INDEX whatsapp_webhook_inbox_pending ON public.whatsapp_webhook_inbox(next_attempt_at, created_at)
  WHERE state IN ('pending', 'processing');

CREATE OR REPLACE FUNCTION public.claim_whatsapp_ingress_batch(
  p_company_id uuid, p_owner_phone text, p_lease_token uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_batch public.whatsapp_ingress_batches;
  v_last timestamptz;
  v_user uuid;
  v_next_actor_at timestamptz;
  v_next_actor_id text;
  v_messages jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_company_id::text || ':' || p_owner_phone, 0));
  SELECT * INTO v_batch FROM public.whatsapp_ingress_batches
    WHERE company_id=p_company_id AND owner_phone=p_owner_phone AND state IN ('pending','processing')
    FOR UPDATE;
  IF FOUND THEN
    IF v_batch.next_attempt_at>now() OR (v_batch.state='processing' AND v_batch.lease_until>=now()) THEN
      RETURN NULL;
    END IF;
  ELSE
    SELECT max(received_at) INTO v_last FROM public.whatsapp_ingress_messages
      WHERE company_id=p_company_id AND owner_phone=p_owner_phone AND batch_id IS NULL;
    IF v_last IS NULL OR v_last>now()-interval '5 seconds' THEN RETURN NULL; END IF;
    SELECT sender_user_id INTO v_user FROM public.whatsapp_ingress_messages
      WHERE company_id=p_company_id AND owner_phone=p_owner_phone AND batch_id IS NULL
        AND received_at<=v_last
      ORDER BY received_at, id LIMIT 1;
    -- Keep the oldest contiguous actor partition. A revoked sender's rows
    -- cannot make a newer authorized sender's messages fail the same batch.
    SELECT received_at,id INTO v_next_actor_at,v_next_actor_id
      FROM public.whatsapp_ingress_messages
      WHERE company_id=p_company_id AND owner_phone=p_owner_phone AND batch_id IS NULL
        AND received_at<=v_last AND sender_user_id IS DISTINCT FROM v_user
      ORDER BY received_at,id LIMIT 1;
    INSERT INTO public.whatsapp_ingress_batches(company_id,owner_phone,sender_user_id)
      VALUES (p_company_id,p_owner_phone,v_user) RETURNING * INTO v_batch;
    UPDATE public.whatsapp_ingress_messages SET batch_id=v_batch.id
      WHERE id IN (SELECT id FROM public.whatsapp_ingress_messages
        WHERE company_id=p_company_id AND owner_phone=p_owner_phone AND batch_id IS NULL
          AND received_at<=v_last AND sender_user_id IS NOT DISTINCT FROM v_user
          AND (v_next_actor_at IS NULL OR (received_at,id)<(v_next_actor_at,v_next_actor_id))
        ORDER BY received_at,id LIMIT 25);
  END IF;
  UPDATE public.whatsapp_ingress_batches SET state='processing', lease_token=p_lease_token,
    lease_until=now()+interval '2 minutes', attempts=attempts+1 WHERE id=v_batch.id RETURNING * INTO v_batch;
  SELECT jsonb_agg(jsonb_build_object('message',message,'senderUserId',sender_user_id) ORDER BY received_at,id)
    INTO v_messages FROM public.whatsapp_ingress_messages WHERE batch_id=v_batch.id;
  RETURN jsonb_build_object('id',v_batch.id,'companyId',p_company_id,
    'ownerPhone',p_owner_phone,'senderUserId',v_batch.sender_user_id,
    'route',v_batch.dispatch_route,'attempts',v_batch.attempts,'entries',v_messages);
END $$;

CREATE OR REPLACE FUNCTION public.due_whatsapp_ingress_phones(p_limit integer DEFAULT 100)
RETURNS TABLE(company_id uuid, owner_phone text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT q.company_id, q.owner_phone FROM (
    SELECT m.company_id, m.owner_phone, max(m.received_at) + interval '5 seconds' AS due_at
    FROM public.whatsapp_ingress_messages m
    WHERE m.batch_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM public.whatsapp_ingress_batches b
      WHERE b.company_id = m.company_id AND b.owner_phone = m.owner_phone
        AND b.state IN ('pending', 'processing')
    )
    GROUP BY m.company_id, m.owner_phone
    HAVING max(m.received_at) <= now() - interval '5 seconds'
    UNION ALL
    SELECT b.company_id, b.owner_phone, greatest(b.next_attempt_at, b.lease_until) AS due_at
    FROM public.whatsapp_ingress_batches b
    WHERE b.next_attempt_at <= now() AND (b.state = 'pending' OR (b.state = 'processing' AND b.lease_until < now()))
  ) q ORDER BY q.due_at, q.company_id, q.owner_phone LIMIT greatest(1, least(p_limit, 1000));
$$;
