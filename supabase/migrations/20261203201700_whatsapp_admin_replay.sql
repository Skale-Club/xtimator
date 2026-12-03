ALTER TABLE public.whatsapp_webhook_inbox ADD COLUMN replay_requested_at timestamptz;
ALTER TABLE public.whatsapp_ingress_batches ADD COLUMN replay_requested_at timestamptz;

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
    'route',v_batch.dispatch_route,'attempts',v_batch.attempts,'entries',v_messages,'createdAt',v_batch.created_at,'replayRequestedAt',v_batch.replay_requested_at);
END $$;

CREATE FUNCTION public.replay_failed_whatsapp_ingress(
  p_kind text, p_id text, p_failed_at timestamptz, p_actor_id uuid, p_actor_email text
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_hook public.whatsapp_webhook_inbox;
  v_batch public.whatsapp_ingress_batches;
  v_now timestamptz := clock_timestamp();
  v_action constant text := 'whatsapp.ingress.replay';
BEGIN
  IF p_failed_at IS NULL OR p_actor_id IS NULL OR p_actor_email IS NULL THEN RETURN 'invalid'; END IF;

  IF p_kind = 'webhook' AND p_id ~ '^[0-9a-f]{64}$' THEN
    SELECT * INTO v_hook FROM public.whatsapp_webhook_inbox WHERE id=p_id FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  ELSIF p_kind = 'batch' AND p_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    SELECT * INTO v_batch FROM public.whatsapp_ingress_batches WHERE id=p_id::uuid;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(v_batch.company_id::text || ':' || v_batch.owner_phone, 0));
    SELECT * INTO v_batch FROM public.whatsapp_ingress_batches WHERE id=p_id::uuid FOR UPDATE;
    IF NOT FOUND THEN RETURN 'unavailable'; END IF;
  ELSE
    RETURN 'invalid';
  END IF;

  IF EXISTS (SELECT 1 FROM public.admin_audit_log
    WHERE action=v_action AND target_type=p_kind AND target_id=p_id
      AND metadata @> jsonb_build_object('failed_at', p_failed_at)) THEN
    RETURN 'already_queued';
  END IF;

  IF p_failed_at < v_now - interval '7 days' THEN RETURN 'unavailable'; END IF;
  IF p_kind = 'webhook' THEN
    IF v_hook.state <> 'failed' OR v_hook.completed_at IS DISTINCT FROM p_failed_at OR v_hook.payload = '{}'::jsonb
      THEN RETURN 'unavailable'; END IF;
    UPDATE public.whatsapp_webhook_inbox SET state='pending', attempts=0, lease_token=NULL, lease_until=NULL,
      completed_at=NULL, next_attempt_at=v_now, last_error=NULL, replay_requested_at=v_now WHERE id=p_id;
  ELSE
    IF v_batch.state <> 'failed' OR v_batch.completed_at IS DISTINCT FROM p_failed_at OR v_batch.payload_cleared_at IS NOT NULL
      OR NOT EXISTS (SELECT 1 FROM public.whatsapp_ingress_messages WHERE batch_id=v_batch.id)
      OR EXISTS (SELECT 1 FROM public.whatsapp_ingress_messages WHERE batch_id=v_batch.id AND message = '{}'::jsonb)
      THEN RETURN 'unavailable'; END IF;
    IF v_batch.dispatch_route IS NOT NULL AND v_batch.created_at <= v_now - interval '23 hours' THEN RETURN 'dedup_expired'; END IF;
    IF EXISTS (SELECT 1 FROM public.whatsapp_ingress_batches
      WHERE company_id=v_batch.company_id AND owner_phone=v_batch.owner_phone AND state IN ('pending','processing'))
      THEN RETURN 'busy'; END IF;
    UPDATE public.whatsapp_ingress_batches SET state='pending', attempts=0, lease_token=NULL, lease_until=NULL,
      completed_at=NULL, next_attempt_at=v_now, last_error=NULL, replay_requested_at=v_now WHERE id=v_batch.id;
  END IF;

  INSERT INTO public.admin_audit_log(actor_id, actor_email, action, target_type, target_id, metadata)
    VALUES (p_actor_id, p_actor_email, v_action, p_kind, p_id, jsonb_build_object('failed_at', p_failed_at));
  RETURN 'queued';
END $$;

CREATE FUNCTION public.clear_whatsapp_terminal_batches(p_limit integer DEFAULT 1000) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH eligible AS (
    SELECT id FROM public.whatsapp_ingress_batches
    WHERE state IN ('complete','revoked','failed') AND completed_at < now() - interval '7 days' AND payload_cleared_at IS NULL
    ORDER BY completed_at LIMIT greatest(1,least(p_limit,1000)) FOR UPDATE SKIP LOCKED
  ), mark AS (
    UPDATE public.whatsapp_ingress_batches b SET payload_cleared_at=now()
    FROM eligible e WHERE b.id=e.id RETURNING b.id
  )
  UPDATE public.whatsapp_ingress_messages SET message='{}'::jsonb WHERE batch_id IN (SELECT id FROM mark);
END $$;

REVOKE ALL ON FUNCTION public.replay_failed_whatsapp_ingress(text,text,timestamptz,uuid,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.clear_whatsapp_terminal_batches(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.replay_failed_whatsapp_ingress(text,text,timestamptz,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.clear_whatsapp_terminal_batches(integer) TO service_role;
