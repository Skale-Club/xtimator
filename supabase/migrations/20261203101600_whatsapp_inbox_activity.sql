ALTER TABLE public.whatsapp_messages ADD COLUMN provider_sent_at timestamptz;

-- Serialize the inbox summary and unread increment with the message insert.
-- Late webhooks cannot rewind the thread or open a new Meta reply window.
CREATE FUNCTION public.update_whatsapp_inbox_activity() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_activity_at timestamptz := COALESCE(NEW.provider_sent_at, NEW.created_at);
  v_preview text;
BEGIN
  v_preview := CASE NEW.msg_type
    WHEN 'image' THEN '📷 Photo'
    WHEN 'audio' THEN '🎤 Voice message'
    WHEN 'document' THEN '📄 Document'
    ELSE btrim(regexp_replace(COALESCE(NEW.body, ''), '\s+', ' ', 'g'))
  END;
  IF length(v_preview) > 80 THEN v_preview := left(v_preview, 80) || '…'; END IF;

  UPDATE public.whatsapp_conversations
  SET last_message_at = greatest(last_message_at, v_activity_at),
      last_message_preview = CASE WHEN last_message_at IS NULL OR last_message_at <= v_activity_at
        THEN v_preview ELSE last_message_preview END,
      last_inbound_at = CASE WHEN NEW.direction = 'inbound'
        THEN greatest(last_inbound_at, NEW.provider_sent_at) ELSE last_inbound_at END,
      unread_count = unread_count + CASE WHEN NEW.direction = 'inbound' THEN 1 ELSE 0 END,
      updated_at = greatest(updated_at, NEW.created_at)
  WHERE id = NEW.conversation_id AND company_id = NEW.company_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER whatsapp_update_inbox_activity AFTER INSERT ON public.whatsapp_messages
FOR EACH ROW EXECUTE FUNCTION public.update_whatsapp_inbox_activity();

REVOKE ALL ON FUNCTION public.update_whatsapp_inbox_activity() FROM PUBLIC, anon, authenticated;
