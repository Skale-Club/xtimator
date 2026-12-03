CREATE FUNCTION public.apply_whatsapp_owner_opt_out(
  p_company_id uuid, p_user_id uuid, p_phone text, p_provider_sent_at timestamptz
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.notification_preferences p
  SET whatsapp_opt_in_at = NULL,
      categories = categories || pg_catalog.jsonb_build_object(
        'estimate', COALESCE(categories -> 'estimate', '{}'::jsonb) || '{"whatsapp": false}'::jsonb,
        'billing', COALESCE(categories -> 'billing', '{}'::jsonb) || '{"whatsapp": false}'::jsonb,
        'system', COALESCE(categories -> 'system', '{}'::jsonb) || '{"whatsapp": false}'::jsonb
      ),
      updated_at = pg_catalog.now()
  WHERE p.user_id = p_user_id
    AND (p.whatsapp_opt_in_at IS NULL OR p.whatsapp_opt_in_at <= p_provider_sent_at)
    AND EXISTS (
      SELECT 1 FROM public.resolve_whatsapp_sender_authority(p_phone) s
      WHERE s.company_id = p_company_id AND s.user_id = p_user_id AND s.authorized
    );
$$;

REVOKE ALL ON FUNCTION public.apply_whatsapp_owner_opt_out(uuid, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_whatsapp_owner_opt_out(uuid, uuid, text, timestamptz) TO service_role;
