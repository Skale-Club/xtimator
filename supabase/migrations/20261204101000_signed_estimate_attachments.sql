-- Stage archive keys before object uploads. A successful signature pins the
-- archive in the same transaction. Account erasure releases those references
-- so the storage sweep can remove the now-unreferenced private copies.
CREATE TABLE public.estimate_signature_photo_archives (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  estimate_id uuid NOT NULL,
  photo_ids uuid[] NOT NULL CHECK (cardinality(photo_ids) BETWEEN 1 AND 50),
  signature_id uuid UNIQUE REFERENCES public.estimate_signatures(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.estimate_signature_photo_archives ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.estimate_signature_photo_archives FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.estimate_signature_photo_archives TO service_role;
CREATE INDEX estimate_signature_photo_archives_cleanup
  ON public.estimate_signature_photo_archives(created_at, id) WHERE signature_id IS NULL;

-- Supabase development has a private photos bucket with tenant policies for
-- ordinary uploads. Only service-side code can access the archive namespace.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    EXECUTE $policy$
      CREATE POLICY protect_signed_estimate_photo_archive ON storage.objects
        AS RESTRICTIVE FOR ALL TO anon, authenticated
        USING (bucket_id <> 'photos' OR split_part(name, '/', 2) <> 'signed-estimate-photos')
        WITH CHECK (bucket_id <> 'photos' OR split_part(name, '/', 2) <> 'signed-estimate-photos')
    $policy$;
  END IF;
END
$$;

CREATE FUNCTION public.lock_estimate_photo_parent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  old_estimate uuid := CASE WHEN TG_OP <> 'INSERT' THEN OLD.estimate_id END;
  new_estimate uuid := CASE WHEN TG_OP <> 'DELETE' THEN NEW.estimate_id END;
BEGIN
  PERFORM 1 FROM public.estimates
    WHERE id IN (old_estimate, new_estimate) ORDER BY id FOR UPDATE;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.lock_estimate_photo_parent() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER trg_lock_estimate_photo_parent
  BEFORE INSERT OR UPDATE OR DELETE ON public.estimate_photos
  FOR EACH ROW EXECUTE FUNCTION public.lock_estimate_photo_parent();

CREATE FUNCTION public.pin_signed_estimate_photo_archive()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  manifest jsonb := NEW.signed_content->'attachments';
  current_photos jsonb := '[]'::jsonb;
  reviewed_photos jsonb;
  reviewed_ids uuid[];
  archive_id uuid;
BEGIN
  -- v3 remains readable and writable by the preceding build during migration.
  IF (NEW.signed_content->>'version') IS DISTINCT FROM '4' THEN RETURN NEW; END IF;
  IF jsonb_typeof(manifest) IS DISTINCT FROM 'array' OR jsonb_array_length(manifest) > 50 THEN
    RAISE EXCEPTION 'estimate_attachments_unavailable' USING ERRCODE = 'P0026';
  END IF;

  -- sign_estimate_atomic already holds the estimate row. Photo-row locks
  -- serialize caption and source edits. NOWAIT lets a concurrent removal
  -- finish without a lock cycle through the cascaded attachment delete.
  PERFORM 1 FROM public.estimates WHERE id = NEW.estimate_id FOR UPDATE;
  IF (NEW.signed_content #> '{presentation_settings,sections,photos}') IS DISTINCT FROM 'false'::jsonb THEN
    BEGIN
      PERFORM p.id FROM public.estimate_photos ep JOIN public.photos p ON p.id = ep.photo_id
        WHERE ep.estimate_id = NEW.estimate_id ORDER BY p.id FOR SHARE OF p NOWAIT;
    EXCEPTION WHEN lock_not_available THEN
      RAISE EXCEPTION 'estimate_attachments_changed' USING ERRCODE = 'P0025';
    END;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'source_path', p.storage_path, 'sort_order', ep.sort_order, 'caption', p.caption
    ) ORDER BY ep.sort_order, p.id), '[]'::jsonb)
      INTO current_photos
      FROM public.estimate_photos ep
      JOIN public.estimates e ON e.id = ep.estimate_id
      JOIN public.photos p ON p.id = ep.photo_id AND p.company_id = e.company_id AND p.project_id = e.project_id
      WHERE ep.estimate_id = NEW.estimate_id AND ep.company_id = e.company_id;
  END IF;

  SELECT coalesce(jsonb_agg(element - 'sha256' ORDER BY n), '[]'::jsonb),
      array_agg((element->>'id')::uuid ORDER BY n)
    INTO reviewed_photos, reviewed_ids FROM jsonb_array_elements(manifest) WITH ORDINALITY AS item(element, n);
  IF current_photos IS DISTINCT FROM reviewed_photos THEN
    RAISE EXCEPTION 'estimate_attachments_changed' USING ERRCODE = 'P0025';
  END IF;
  IF reviewed_ids IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(manifest) AS item(element)
      WHERE coalesce(element->>'sha256', '') !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'estimate_attachments_unavailable' USING ERRCODE = 'P0026';
  END IF;

  archive_id := (NEW.signed_content->>'attachment_archive')::uuid;
  UPDATE public.estimate_signature_photo_archives SET signature_id = NEW.id
    WHERE id = archive_id AND company_id = NEW.company_id AND estimate_id = NEW.estimate_id
      AND photo_ids = reviewed_ids AND signature_id IS NULL
      AND created_at >= clock_timestamp() - interval '1 hour';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'estimate_attachments_unavailable' USING ERRCODE = 'P0026';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.pin_signed_estimate_photo_archive() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER trg_pin_signed_estimate_photo_archive
  AFTER INSERT ON public.estimate_signatures
  FOR EACH ROW EXECUTE FUNCTION public.pin_signed_estimate_photo_archive();
