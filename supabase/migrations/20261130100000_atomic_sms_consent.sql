BEGIN;

-- Audit rows also serve as the committed replay marker. Serialize each provider
-- ID, then commit every tenant mutation together with its audit event.
CREATE OR REPLACE FUNCTION public.process_twilio_inbound_sms(
  p_message_sid text, p_from_phone text, p_body text, p_keyword text, p_demo_company_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_client record;
  v_matches integer := 0;
  v_phone text;
BEGIN
  IF p_message_sid IS NULL OR p_message_sid !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_from_phone IS NULL OR p_from_phone !~ '^\+[1-9][0-9]{9,14}$'
     OR p_body IS NULL OR pg_catalog.length(p_body) > 16000
     OR p_keyword IS NULL OR p_keyword NOT IN ('stop', 'start', 'help', 'other') THEN
    RAISE EXCEPTION 'Invalid inbound SMS' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('twilio:' || p_message_sid, 0));
  IF EXISTS (SELECT 1 FROM public.client_message_events WHERE twilio_message_sid = p_message_sid) THEN
    RETURN pg_catalog.jsonb_build_object('duplicate', true);
  END IF;
  v_phone := pg_catalog.right(pg_catalog.regexp_replace(p_from_phone, '[^0-9]', '', 'g'), 10);
  FOR v_client IN
    SELECT c.id, c.company_id, c.sms_consent_status FROM public.clients AS c
    WHERE c.phone_normalized = v_phone
      AND (p_demo_company_id IS NULL OR c.company_id <> p_demo_company_id)
      AND NOT EXISTS (SELECT 1 FROM public.demo_config AS d WHERE d.company_id = c.company_id)
    ORDER BY c.id FOR UPDATE OF c
  LOOP
    IF p_keyword = 'stop' THEN
      UPDATE public.clients SET sms_opted_out_at = pg_catalog.now(), sms_consent_status = 'revoked'
      WHERE id = v_client.id;
    ELSIF p_keyword = 'start' THEN
      UPDATE public.clients SET
        sms_opted_out_at = NULL,
        sms_consent_status = CASE WHEN v_client.sms_consent_status = 'revoked' THEN 'granted' ELSE sms_consent_status END,
        sms_consent_method = CASE WHEN v_client.sms_consent_status = 'revoked' THEN 'explicit_opt_in' ELSE sms_consent_method END,
        sms_consent_recorded_at = CASE WHEN v_client.sms_consent_status = 'revoked' THEN pg_catalog.now() ELSE sms_consent_recorded_at END
      WHERE id = v_client.id;
    END IF;
    INSERT INTO public.client_message_events(company_id, client_id, from_phone, keyword_type, raw_body, twilio_message_sid)
      VALUES (v_client.company_id, v_client.id, p_from_phone, p_keyword, p_body, p_message_sid);
    v_matches := v_matches + 1;
  END LOOP;
  -- Preserve unresolved events, but never write to the read-only demo tenant.
  IF v_matches = 0 AND NOT EXISTS (SELECT 1 FROM public.clients WHERE phone_normalized = v_phone) THEN
    INSERT INTO public.client_message_events(from_phone, keyword_type, raw_body, twilio_message_sid)
      VALUES (p_from_phone, p_keyword, p_body, p_message_sid);
  END IF;
  RETURN pg_catalog.jsonb_build_object('duplicate', false, 'matched_clients', v_matches);
END;
$$;
REVOKE ALL ON FUNCTION public.process_twilio_inbound_sms(text,text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_twilio_inbound_sms(text,text,text,text,uuid) TO service_role;
COMMENT ON FUNCTION public.process_twilio_inbound_sms(text,text,text,text,uuid) IS
  'Signed server-only SMS ingress: atomic consent/audit, serialized MessageSid replay and demo exclusion.';
NOTIFY pgrst, 'reload schema';
COMMIT;
