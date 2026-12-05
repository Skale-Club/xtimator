-- Apply after the server-side photo upload handlers are deployed.
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NOT NULL THEN
    DROP POLICY IF EXISTS company_photos_insert ON storage.objects;
  END IF;
END;
$$;
