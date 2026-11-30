-- A canceled capture upload can still be in flight at the server after the
-- client loses the reply. Fence the photo row insert before checking for the
-- object to delete. Keep the fence for the lifetime of the owning project.
CREATE TABLE public.capture_photo_cancellations (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  photo_id uuid NOT NULL,
  PRIMARY KEY (project_id, company_id, photo_id)
);

ALTER TABLE public.capture_photo_cancellations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.capture_photo_cancellations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.capture_photo_cancellations TO authenticated;

CREATE POLICY capture_photo_cancellation_read
  ON public.capture_photo_cancellations FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.company_id = capture_photo_cancellations.company_id
        AND m.user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY capture_photo_cancellation_write
  ON public.capture_photo_cancellations FOR INSERT TO authenticated
  WITH CHECK (
    NOT public.is_demo_user()
    AND NOT public.is_demo_company(company_id)
    AND EXISTS (
      SELECT 1 FROM public.company_members m
      WHERE m.company_id = capture_photo_cancellations.company_id
        AND m.user_id = (SELECT auth.uid())
    )
  );

CREATE FUNCTION public.lock_capture_photo_cancellation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Serialize the competing inserts. Under READ COMMITTED the lookup after
  -- the lock sees cancellations committed while the photo insert waited.
  IF TG_TABLE_NAME = 'capture_photo_cancellations' THEN
    IF public.is_demo_user() OR public.is_demo_company(NEW.company_id) OR NOT EXISTS (
      SELECT 1 FROM public.company_members m
      JOIN public.projects p ON p.company_id = m.company_id
      WHERE m.company_id = NEW.company_id
        AND m.user_id = (SELECT auth.uid())
        AND p.id = NEW.project_id
    ) THEN
      RAISE insufficient_privilege USING MESSAGE = 'Capture photo cancellation is outside the writable project';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.photo_id::text, 902114784));
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.id::text, 902114784));
    IF EXISTS (
      SELECT 1 FROM public.capture_photo_cancellations c
      WHERE c.project_id = NEW.project_id AND c.company_id = NEW.company_id AND c.photo_id = NEW.id
    ) THEN
      RAISE check_violation USING MESSAGE = 'Capture photo upload was canceled';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.lock_capture_photo_cancellation() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER lock_capture_photo_cancellation
  BEFORE INSERT ON public.capture_photo_cancellations
  FOR EACH ROW EXECUTE FUNCTION public.lock_capture_photo_cancellation();

CREATE TRIGGER reject_canceled_capture_photo
  BEFORE INSERT OR UPDATE OF id, company_id, project_id ON public.photos
  FOR EACH ROW EXECUTE FUNCTION public.lock_capture_photo_cancellation();
