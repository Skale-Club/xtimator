-- Bind owner commands to the document, item order and contact shown on WhatsApp.
ALTER TABLE public.whatsapp_sessions ADD COLUMN reviewed jsonb, ADD COLUMN review_generation uuid, ADD COLUMN reviewed_at timestamptz;
ALTER TABLE public.whatsapp_estimate_session_watermarks ADD COLUMN recovery_command_id uuid REFERENCES public.whatsapp_estimate_commands(id) ON DELETE SET NULL;
ALTER TABLE public.whatsapp_estimate_delivery_channels
  ADD COLUMN client_id uuid, ADD COLUMN destination text;
ALTER TABLE public.whatsapp_estimate_commands ADD COLUMN retry_delivery boolean NOT NULL DEFAULT false;
ALTER TABLE public.whatsapp_estimate_delivery_channels DROP CONSTRAINT whatsapp_estimate_delivery_channels_status_check;
ALTER TABLE public.whatsapp_estimate_delivery_channels ADD CHECK (status IN ('dispatching','sent','unverified','retryable'));

CREATE FUNCTION public.whatsapp_estimate_review(p_company_id uuid, p_project_id uuid, p_estimate_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('revision', e.updated_at, 'clientId', p.client_id, 'name', c.name,
    'email', nullif(btrim(c.email),''), 'phone', nullif(btrim(c.phone),''),
    'sections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'items', coalesce((
      SELECT jsonb_agg(i.id ORDER BY coalesce(i.sort_order,0), i.id) FROM public.estimate_items i
      WHERE i.section_id=s.id AND i.company_id=e.company_id),'[]'::jsonb))
      ORDER BY coalesce(s.sort_order,0), s.id) FROM public.estimate_sections s
      WHERE s.estimate_id=e.id AND s.company_id=e.company_id),'[]'::jsonb))
  FROM public.estimates e JOIN public.projects p ON p.id=e.project_id AND p.company_id=e.company_id
  LEFT JOIN public.clients c ON c.id=p.client_id AND c.company_id=p.company_id
  WHERE e.id=p_estimate_id AND e.project_id=p_project_id AND e.company_id=p_company_id
    AND e.is_current AND NOT e.generation_staged;
$$;

-- Legacy sessions deliberately have no review. A successful refresh installs the
-- exact snapshot rendered in the reply, only while its session is still current.
CREATE FUNCTION public.whatsapp_bind_estimate_review(p_company_id uuid, p_phone_number text, p_sender_user_id uuid,
  p_session_id uuid, p_estimate_id uuid, p_review jsonb, p_expected_generation uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE s public.whatsapp_sessions%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_estimate_owner_lock(p_company_id,p_phone_number);
  IF NOT public.whatsapp_estimate_actor_is_authorized(p_company_id,p_phone_number,p_sender_user_id) THEN RETURN false; END IF;
  SELECT * INTO s FROM public.whatsapp_sessions WHERE company_id=p_company_id AND phone_number=p_phone_number
    AND expires_at>clock_timestamp() ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.whatsapp_estimate_session_watermarks w WHERE w.company_id=p_company_id
      AND w.phone_number=p_phone_number AND w.session_id=s.id AND w.sender_user_id IS DISTINCT FROM p_sender_user_id)
    OR s.id IS DISTINCT FROM p_session_id OR s.draft_estimate_id IS DISTINCT FROM p_estimate_id OR s.state <> 'awaiting_confirm'
    OR s.review_generation IS DISTINCT FROM p_expected_generation OR p_review IS NULL
    OR p_review IS DISTINCT FROM public.whatsapp_estimate_review(p_company_id,s.draft_project_id,p_estimate_id)
    THEN RETURN false; END IF;
  UPDATE public.whatsapp_sessions SET reviewed=p_review, review_generation=gen_random_uuid(), reviewed_at=clock_timestamp() WHERE id=s.id;
  RETURN true;
END;
$$;

DROP FUNCTION public.whatsapp_open_estimate_session(uuid,text,uuid,uuid,uuid,text,timestamptz,timestamptz);
CREATE OR REPLACE FUNCTION public.whatsapp_open_estimate_session(
  p_company_id uuid, p_phone_number text, p_sender_user_id uuid, p_project_id uuid, p_estimate_id uuid,
  p_state text, p_requested_at timestamptz, p_expires_at timestamptz, p_review jsonb DEFAULT NULL
) RETURNS boolean LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_watermark public.whatsapp_estimate_session_watermarks%ROWTYPE;
  v_session_id uuid;
BEGIN
  PERFORM public.whatsapp_estimate_owner_lock(p_company_id, p_phone_number);
  IF p_requested_at IS NULL OR p_expires_at IS NULL OR p_expires_at <= clock_timestamp()
     OR NOT public.whatsapp_estimate_actor_is_authorized(p_company_id, p_phone_number, p_sender_user_id)
     OR p_state IS NULL OR p_state NOT IN ('awaiting_confirm', 'awaiting_details')
     OR NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND company_id = p_company_id)
     OR (p_state = 'awaiting_details' AND p_estimate_id IS NOT NULL)
     OR (p_state = 'awaiting_confirm' AND NOT EXISTS (
       SELECT 1 FROM public.estimates WHERE id = p_estimate_id AND company_id = p_company_id
         AND project_id = p_project_id AND is_current AND NOT generation_staged
     )) THEN
    RETURN false;
  END IF;

  IF p_state='awaiting_confirm' AND p_review IS NOT NULL AND p_review IS DISTINCT FROM
    public.whatsapp_estimate_review(p_company_id,p_project_id,p_estimate_id) THEN RETURN false; END IF;

  SELECT * INTO v_watermark FROM public.whatsapp_estimate_session_watermarks
    WHERE company_id = p_company_id AND phone_number = p_phone_number;
  IF v_watermark.requested_at > p_requested_at THEN
    RETURN false;
  END IF;
  IF v_watermark.requested_at = p_requested_at THEN
    RETURN v_watermark.sender_user_id IS NOT DISTINCT FROM p_sender_user_id
      AND EXISTS (SELECT 1 FROM public.whatsapp_sessions
      WHERE id = v_watermark.session_id AND company_id = p_company_id AND phone_number = p_phone_number
        AND draft_project_id = p_project_id AND draft_estimate_id IS NOT DISTINCT FROM p_estimate_id
        AND (p_review IS NULL OR reviewed IS NOT DISTINCT FROM p_review) AND state = p_state AND expires_at > clock_timestamp());
  END IF;
  IF v_watermark.session_id IS NULL AND EXISTS (
    SELECT 1 FROM public.whatsapp_sessions WHERE company_id = p_company_id
      AND phone_number = p_phone_number AND created_at > p_requested_at AND expires_at > clock_timestamp()
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO public.whatsapp_sessions (company_id, phone_number, state, draft_project_id, draft_estimate_id, expires_at, reviewed, review_generation, reviewed_at)
    VALUES (p_company_id, p_phone_number, p_state, p_project_id, p_estimate_id, p_expires_at, p_review, CASE WHEN p_review IS NOT NULL THEN gen_random_uuid() END, CASE WHEN p_review IS NOT NULL THEN clock_timestamp() END)
    RETURNING id INTO v_session_id;
  INSERT INTO public.whatsapp_estimate_session_watermarks (company_id, phone_number, requested_at, session_id, sender_user_id)
    VALUES (p_company_id, p_phone_number, p_requested_at, v_session_id, p_sender_user_id)
    ON CONFLICT (company_id, phone_number) DO UPDATE SET
      requested_at = excluded.requested_at, session_id = excluded.session_id, sender_user_id = excluded.sender_user_id, recovery_command_id=NULL;
  DELETE FROM public.whatsapp_sessions WHERE company_id = p_company_id AND phone_number = p_phone_number
    AND id <> v_session_id;
  RETURN true;
END;
$$;

DROP FUNCTION public.whatsapp_claim_estimate_command(uuid,text,uuid,uuid,uuid,uuid,text,text,text,uuid);
CREATE OR REPLACE FUNCTION public.whatsapp_claim_estimate_command(
  p_company_id uuid, p_phone_number text, p_sender_user_id uuid, p_session_id uuid, p_project_id uuid, p_estimate_id uuid,
  p_message_id text, p_command_kind text, p_command_key text, p_attempt_id uuid, p_review_generation uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_session public.whatsapp_sessions%ROWTYPE;
  v_estimate public.estimates%ROWTYPE;
  v_command public.whatsapp_estimate_commands%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_estimate_owner_lock(p_company_id, p_phone_number);
  IF NOT public.whatsapp_estimate_actor_is_authorized(p_company_id, p_phone_number, p_sender_user_id) THEN
    RETURN jsonb_build_object('status', 'stale');
  END IF;
  SELECT * INTO v_command FROM public.whatsapp_estimate_commands
    WHERE company_id = p_company_id AND phone_number = p_phone_number
      AND message_id = p_message_id AND command_key = p_command_key FOR UPDATE;
  IF v_command.finished_at IS NOT NULL OR (v_command.id IS NOT NULL AND
    (v_command.session_id <> p_session_id OR v_command.sender_user_id IS DISTINCT FROM p_sender_user_id)) THEN
    RETURN jsonb_build_object('status', 'replayed');
  END IF;

  SELECT * INTO v_session FROM public.whatsapp_sessions
    WHERE company_id = p_company_id AND phone_number = p_phone_number AND expires_at > clock_timestamp()
    ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;
  IF v_session.id IS DISTINCT FROM p_session_id OR v_session.state IS DISTINCT FROM 'awaiting_confirm'
     OR v_session.draft_project_id IS DISTINCT FROM p_project_id
     OR v_session.draft_estimate_id IS DISTINCT FROM p_estimate_id
     OR EXISTS (SELECT 1 FROM public.whatsapp_estimate_session_watermarks
       WHERE company_id = p_company_id AND phone_number = p_phone_number AND session_id = p_session_id
         AND sender_user_id IS DISTINCT FROM p_sender_user_id) THEN
    RETURN jsonb_build_object('status', 'stale');
  END IF;
  SELECT * INTO v_estimate FROM public.estimates
    WHERE id = p_estimate_id AND company_id = p_company_id AND project_id = p_project_id
      AND is_current AND NOT generation_staged FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND company_id = p_company_id) THEN
    RETURN jsonb_build_object('status', 'stale');
  END IF;
  IF p_command_kind <> 'cancel' AND (v_estimate.client_response IS NOT NULL OR EXISTS (
    SELECT 1 FROM public.estimate_signatures WHERE estimate_id = p_estimate_id
  )) THEN
    RETURN jsonb_build_object('status', 'answered');
  END IF;
  IF p_command_kind IN ('send', 'regenerate') AND (v_estimate.sent_at IS NOT NULL OR v_estimate.status = 'sent')
     AND NOT (p_command_kind = 'send' AND EXISTS (
       SELECT 1 FROM public.whatsapp_estimate_delivery_channels
         WHERE estimate_id = p_estimate_id AND company_id = p_company_id AND status = 'sent'
     )) THEN
    RETURN jsonb_build_object('status', 'already_sent');
  END IF;
  IF p_command_kind <> 'cancel' AND (v_session.reviewed IS NULL OR
      v_session.review_generation IS DISTINCT FROM p_review_generation OR
      v_session.reviewed IS DISTINCT FROM public.whatsapp_estimate_review(p_company_id,p_project_id,p_estimate_id)) THEN
    RETURN jsonb_build_object('status','changed');
  END IF;
  IF EXISTS (SELECT 1 FROM public.whatsapp_estimate_commands WHERE session_id = p_session_id
               AND finished_at IS NULL AND lease_expires_at > clock_timestamp()) THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  INSERT INTO public.whatsapp_estimate_commands (
    company_id, phone_number, sender_user_id, session_id, project_id, estimate_id, message_id,
    command_kind, command_key, attempt_id, lease_expires_at
  ) VALUES (
    p_company_id, p_phone_number, p_sender_user_id, p_session_id, p_project_id, p_estimate_id, p_message_id,
    p_command_kind, p_command_key, p_attempt_id, clock_timestamp() + interval '10 minutes'
  ) ON CONFLICT (company_id, phone_number, message_id, command_key) DO UPDATE SET
    attempt_id = excluded.attempt_id, lease_expires_at = excluded.lease_expires_at
    RETURNING * INTO v_command;
  RETURN jsonb_build_object('status', 'claimed', 'command_id', v_command.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_require_estimate_command(p_command_id uuid, p_attempt_id uuid, p_kind text)
RETURNS public.whatsapp_estimate_commands LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_command public.whatsapp_estimate_commands%ROWTYPE;
  v_session public.whatsapp_sessions%ROWTYPE;
  v_estimate public.estimates%ROWTYPE;
BEGIN
  SELECT * INTO v_command FROM public.whatsapp_estimate_commands WHERE id = p_command_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  PERFORM public.whatsapp_estimate_owner_lock(v_command.company_id, v_command.phone_number);
  IF NOT public.whatsapp_estimate_actor_is_authorized(v_command.company_id, v_command.phone_number, v_command.sender_user_id) THEN
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  IF p_kind = 'regenerate' THEN
    -- Match activate_estimate_version's lock order before locking the estimate.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_command.project_id::text, 0));
  END IF;
  SELECT * INTO v_command FROM public.whatsapp_estimate_commands
    WHERE id = p_command_id AND attempt_id = p_attempt_id AND command_kind = p_kind
      AND finished_at IS NULL AND lease_expires_at > clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  SELECT * INTO v_session FROM public.whatsapp_sessions
    WHERE company_id = v_command.company_id AND phone_number = v_command.phone_number
      AND expires_at > clock_timestamp() ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;
  IF v_session.id IS DISTINCT FROM v_command.session_id OR v_session.state IS DISTINCT FROM 'awaiting_confirm'
     OR v_session.draft_estimate_id IS DISTINCT FROM v_command.estimate_id
     OR v_session.draft_project_id IS DISTINCT FROM v_command.project_id THEN
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  SELECT * INTO v_estimate FROM public.estimates WHERE id = v_command.estimate_id
    AND company_id = v_command.company_id AND project_id = v_command.project_id
    AND is_current AND NOT generation_staged FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  IF p_kind <> 'cancel' AND (v_estimate.client_response IS NOT NULL OR EXISTS (
    SELECT 1 FROM public.estimate_signatures WHERE estimate_id = v_estimate.id
  )) THEN
    RAISE EXCEPTION 'whatsapp_estimate_answered';
  END IF;
  IF p_kind = 'regenerate' AND (v_estimate.sent_at IS NOT NULL OR v_estimate.status = 'sent'
       OR v_estimate.total IS NULL OR v_estimate.total <= 0) THEN
    -- A real confirmation version is never treated as a disposable blank.
    RAISE EXCEPTION 'whatsapp_estimate_session_stale';
  END IF;
  IF p_kind = 'send' AND (v_estimate.sent_at IS NOT NULL OR v_estimate.status = 'sent') AND NOT EXISTS (
    SELECT 1 FROM public.whatsapp_estimate_delivery_channels
      WHERE estimate_id = v_estimate.id AND company_id = v_command.company_id AND status = 'sent'
  ) THEN
    RAISE EXCEPTION 'whatsapp_estimate_already_sent';
  END IF;
  IF p_kind <> 'cancel' AND (v_session.reviewed IS NULL OR v_session.reviewed IS DISTINCT FROM
    public.whatsapp_estimate_review(v_command.company_id,v_command.project_id,v_command.estimate_id)) THEN
    RAISE EXCEPTION 'whatsapp_estimate_changed';
  END IF;
  RETURN v_command;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_set_estimate_client(
  p_command_id uuid, p_attempt_id uuid, p_name text, p_phone text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_command public.whatsapp_estimate_commands%ROWTYPE;
  v_client_id uuid;
  v_is_new boolean;
  v_existing_name text;
BEGIN
  v_command := public.whatsapp_require_estimate_command(p_command_id, p_attempt_id, 'edit');
  IF coalesce(btrim(p_name), '') = '' OR p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RAISE EXCEPTION 'invalid_whatsapp_estimate_contact';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp-estimate-client:' || v_command.company_id || ':' || p_phone, 0));
  IF (SELECT count(*) FROM public.clients WHERE company_id = v_command.company_id AND phone = p_phone) > 1 THEN
    RAISE EXCEPTION 'ambiguous_whatsapp_estimate_contact';
  END IF;
  SELECT id,name INTO v_client_id,v_existing_name FROM public.clients WHERE company_id = v_command.company_id AND phone = p_phone FOR UPDATE;
  v_is_new := NOT FOUND;
  IF v_is_new THEN
    INSERT INTO public.clients (company_id, name, phone) VALUES (v_command.company_id, p_name, p_phone)
      RETURNING id INTO v_client_id;
  ELSE
    IF lower(btrim(v_existing_name)) IS DISTINCT FROM lower(btrim(p_name)) THEN
      RAISE EXCEPTION 'ambiguous_whatsapp_estimate_contact';
    END IF;
  END IF;
  UPDATE public.projects SET client_id = v_client_id WHERE id = v_command.project_id AND company_id = v_command.company_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'whatsapp_estimate_session_stale'; END IF;
  PERFORM public.whatsapp_finish_estimate_command(p_command_id, p_attempt_id);
  RETURN jsonb_build_object('client_id', v_client_id, 'is_new', v_is_new);
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_prepare_estimate_delivery(
  p_command_id uuid, p_attempt_id uuid, p_client_id uuid, p_share_expires_at timestamptz
) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_command public.whatsapp_estimate_commands%ROWTYPE;
BEGIN
  v_command := public.whatsapp_require_estimate_command(p_command_id, p_attempt_id, 'send');
  PERFORM id FROM public.projects WHERE id = v_command.project_id AND company_id = v_command.company_id
    AND client_id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'whatsapp_estimate_session_stale'; END IF;
  UPDATE public.whatsapp_estimate_commands SET retry_delivery=true WHERE id=p_command_id;
  UPDATE public.estimates SET workflow_status = 'consolidated',
    consolidated_at = coalesce(consolidated_at, clock_timestamp()), share_expires_at = p_share_expires_at
    WHERE id = v_command.estimate_id AND company_id = v_command.company_id;
  UPDATE public.whatsapp_sessions SET reviewed = jsonb_set(reviewed,'{revision}',to_jsonb(e.updated_at))
    FROM public.estimates e WHERE whatsapp_sessions.id=v_command.session_id AND e.id=v_command.estimate_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_claim_estimate_delivery_channel(
  p_command_id uuid, p_attempt_id uuid, p_client_id uuid, p_channel text
) RETURNS text LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_command public.whatsapp_estimate_commands%ROWTYPE;
  v_status text;
  v_destination text;
BEGIN
  v_command := public.whatsapp_require_estimate_command(p_command_id, p_attempt_id, 'send');
  PERFORM id FROM public.projects WHERE id = v_command.project_id AND company_id = v_command.company_id
    AND client_id = p_client_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'whatsapp_estimate_session_stale'; END IF;
  SELECT reviewed->>CASE p_channel WHEN 'email' THEN 'email' ELSE 'phone' END INTO v_destination
    FROM public.whatsapp_sessions WHERE id=v_command.session_id;
  IF v_destination IS NULL THEN RAISE EXCEPTION 'whatsapp_estimate_changed'; END IF;
  INSERT INTO public.whatsapp_estimate_delivery_channels (estimate_id, company_id, command_id, attempt_id, channel, status, client_id, destination)
    VALUES (v_command.estimate_id, v_command.company_id, p_command_id, p_attempt_id, p_channel, 'dispatching', p_client_id, v_destination)
    ON CONFLICT (estimate_id, channel) DO UPDATE SET status='dispatching', command_id=p_command_id, attempt_id=p_attempt_id,
      client_id=p_client_id, destination=v_destination
    WHERE whatsapp_estimate_delivery_channels.status='retryable';
  IF FOUND THEN RETURN 'claimed'; END IF;
  SELECT status INTO v_status FROM public.whatsapp_estimate_delivery_channels
    WHERE estimate_id = v_command.estimate_id AND company_id = v_command.company_id AND channel = p_channel;
  RETURN v_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_record_estimate_delivery_channel(
  p_command_id uuid, p_attempt_id uuid, p_channel text, p_client_id uuid,
  p_recipient_email text, p_recipient_phone text, p_provider_message_id text,
  p_sent boolean, p_error text
) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_command public.whatsapp_estimate_commands%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  -- The channel's durable reservation is the authority once dispatch starts.
  -- Record its result even if the session expires or is replaced during IO.
  SELECT * INTO v_command FROM public.whatsapp_estimate_commands WHERE id = p_command_id;
  PERFORM id FROM public.estimates WHERE id = v_command.estimate_id AND company_id = v_command.company_id FOR UPDATE;
  UPDATE public.whatsapp_estimate_delivery_channels SET status = CASE WHEN p_sent THEN 'sent' WHEN p_error LIKE 'pre_dispatch:%' OR p_error='provider_rejected' THEN 'retryable' ELSE 'unverified' END
    WHERE estimate_id = v_command.estimate_id AND company_id = v_command.company_id
      AND command_id = p_command_id AND attempt_id = p_attempt_id AND channel = p_channel AND status = 'dispatching';
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.estimate_deliveries (estimate_id, company_id, channel, format, recipient_email, recipient_phone,
    provider, provider_message_id, status, error_message, sent_at)
    VALUES (v_command.estimate_id, v_command.company_id, p_channel, 'online_link', p_recipient_email, p_recipient_phone,
      CASE WHEN p_channel = 'email' THEN 'resend' ELSE 'twilio' END, p_provider_message_id,
      CASE WHEN p_sent THEN 'sent' ELSE 'failed' END, p_error, CASE WHEN p_sent THEN v_now ELSE NULL END);
  IF p_sent THEN
    -- Mark our own bookkeeping change only when the reviewed revision was current
    -- immediately before this write; a concurrent external edit stays detectable.
    DECLARE v_same boolean; BEGIN
    SELECT (s.reviewed->>'revision')::timestamptz = e.updated_at INTO v_same FROM public.whatsapp_sessions s
      JOIN public.estimates e ON e.id=v_command.estimate_id WHERE s.id=v_command.session_id;
    UPDATE public.estimates SET sent_at = coalesce(sent_at, v_now),
      status = CASE WHEN status = 'draft' AND client_response IS NULL THEN 'sent' ELSE status END
      WHERE id = v_command.estimate_id AND company_id = v_command.company_id;
    IF v_same THEN
      UPDATE public.whatsapp_sessions SET reviewed=jsonb_set(reviewed,'{revision}',to_jsonb(e.updated_at))
        FROM public.estimates e WHERE whatsapp_sessions.id=v_command.session_id AND e.id=v_command.estimate_id;
    END IF;
    END;
    UPDATE public.projects SET status = 'sent'
      WHERE id = v_command.project_id AND company_id = v_command.company_id
        AND status IN ('draft', 'estimate_ready') AND EXISTS (
          SELECT 1 FROM public.estimates WHERE id = v_command.estimate_id AND is_current AND client_response IS NULL
        );
    UPDATE public.clients SET preferred_language = (
      SELECT language FROM public.estimates WHERE id = v_command.estimate_id AND company_id = v_command.company_id
    ) WHERE id = p_client_id AND company_id = v_command.company_id AND preferred_language IS NULL;
    INSERT INTO public.estimate_activity (project_id, company_id, estimate_id, event_type, metadata)
      VALUES (v_command.project_id, v_command.company_id, v_command.estimate_id, 'estimate_sent',
        jsonb_build_object('channel', p_channel, 'via', 'whatsapp-bot'));
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.whatsapp_finish_estimate_command(p_command_id uuid, p_attempt_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_command public.whatsapp_estimate_commands%ROWTYPE;
BEGIN
  SELECT * INTO v_command FROM public.whatsapp_estimate_commands WHERE id = p_command_id;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM public.whatsapp_estimate_owner_lock(v_command.company_id, v_command.phone_number);
  UPDATE public.whatsapp_estimate_commands SET finished_at = clock_timestamp()
    WHERE id = p_command_id AND attempt_id = p_attempt_id AND finished_at IS NULL
    RETURNING * INTO v_command;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_command.command_kind IN ('send','cancel') THEN
    UPDATE public.whatsapp_estimate_session_watermarks
      SET recovery_command_id=CASE WHEN v_command.command_kind='send' AND v_command.retry_delivery THEN v_command.id END
      WHERE company_id=v_command.company_id AND phone_number=v_command.phone_number AND session_id=v_command.session_id;
  END IF;
  IF v_command.command_kind = 'send' AND NOT v_command.retry_delivery AND EXISTS (
    SELECT 1 FROM public.whatsapp_estimate_delivery_channels
      WHERE estimate_id = v_command.estimate_id AND company_id = v_command.company_id AND status = 'sent'
  ) THEN
    DELETE FROM public.whatsapp_sessions AS previous USING public.whatsapp_sessions AS completed
      WHERE completed.id = v_command.session_id AND completed.company_id = v_command.company_id
        AND completed.phone_number = v_command.phone_number AND completed.draft_estimate_id = v_command.estimate_id
        AND previous.company_id = completed.company_id AND previous.phone_number = completed.phone_number
        AND (previous.created_at, previous.id) <= (completed.created_at, completed.id);
  END IF;
END;
$$;


CREATE FUNCTION public.whatsapp_resume_partial_delivery(p_company_id uuid,p_phone_number text,p_sender_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE cmd public.whatsapp_estimate_commands%ROWTYPE; existing public.whatsapp_sessions%ROWTYPE;
BEGIN
  PERFORM public.whatsapp_estimate_owner_lock(p_company_id,p_phone_number);
  IF NOT public.whatsapp_estimate_actor_is_authorized(p_company_id,p_phone_number,p_sender_user_id) THEN RETURN NULL; END IF;
  SELECT * INTO existing FROM public.whatsapp_sessions WHERE company_id=p_company_id AND phone_number=p_phone_number
    AND expires_at>now() ORDER BY created_at DESC,id DESC LIMIT 1;
  SELECT c.* INTO cmd FROM public.whatsapp_estimate_commands c
    JOIN public.estimates e ON e.id=c.estimate_id AND e.project_id=c.project_id AND e.company_id=c.company_id
    JOIN public.whatsapp_estimate_session_watermarks w ON w.company_id=c.company_id AND w.phone_number=c.phone_number
      AND w.recovery_command_id=c.id
    WHERE c.company_id=p_company_id AND c.phone_number=p_phone_number AND c.sender_user_id IS NOT DISTINCT FROM p_sender_user_id
      AND c.command_kind='send' AND c.retry_delivery AND c.finished_at IS NOT NULL
      AND e.is_current AND NOT e.generation_staged AND e.client_response IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.estimate_signatures WHERE estimate_id=e.id)
    ORDER BY c.finished_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF existing.id IS NOT NULL THEN
    IF existing.state <> 'awaiting_confirm' OR existing.draft_estimate_id IS DISTINCT FROM cmd.estimate_id
      OR existing.draft_project_id IS DISTINCT FROM cmd.project_id
      OR NOT EXISTS (SELECT 1 FROM public.whatsapp_estimate_session_watermarks w
        WHERE w.company_id=p_company_id AND w.phone_number=p_phone_number AND w.session_id=existing.id
          AND w.sender_user_id IS NOT DISTINCT FROM p_sender_user_id AND w.recovery_command_id=cmd.id)
      THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('id',existing.id,'state',existing.state,'draft_project_id',existing.draft_project_id,
      'draft_estimate_id',existing.draft_estimate_id,'review_generation',existing.review_generation);
  END IF;
  IF NOT public.whatsapp_open_estimate_session(p_company_id,p_phone_number,p_sender_user_id,cmd.project_id,
    cmd.estimate_id,'awaiting_confirm',clock_timestamp(),clock_timestamp()+interval '30 minutes',NULL) THEN RETURN NULL; END IF;
  UPDATE public.whatsapp_estimate_session_watermarks SET recovery_command_id=cmd.id
    WHERE company_id=p_company_id AND phone_number=p_phone_number;
  SELECT * INTO existing FROM public.whatsapp_sessions WHERE company_id=p_company_id AND phone_number=p_phone_number
    AND expires_at>now() ORDER BY created_at DESC,id DESC LIMIT 1;
  RETURN jsonb_build_object('id',existing.id,'state',existing.state,'draft_project_id',existing.draft_project_id,
    'draft_estimate_id',existing.draft_estimate_id,'review_generation',NULL);
END;
$$;

CREATE FUNCTION public.whatsapp_review_is_current(p_company_id uuid, p_session_id uuid, p_review_generation uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.whatsapp_sessions s WHERE s.company_id=p_company_id AND s.id=p_session_id
   AND s.expires_at>now() AND s.review_generation=p_review_generation AND s.reviewed IS NOT NULL
   AND s.reviewed=public.whatsapp_estimate_review(s.company_id,s.draft_project_id,s.draft_estimate_id));
$$;

DO $grants$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT oid::regprocedure FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN
    ('whatsapp_estimate_review','whatsapp_bind_estimate_review','whatsapp_open_estimate_session',
     'whatsapp_claim_estimate_command','whatsapp_resume_partial_delivery','whatsapp_review_is_current')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated',f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role',f);
  END LOOP;
END;
$grants$;
NOTIFY pgrst,'reload schema';
