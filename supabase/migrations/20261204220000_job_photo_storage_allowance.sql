ALTER TABLE public.photos
  ADD COLUMN IF NOT EXISTS storage_bytes integer CHECK (storage_bytes > 0),
  ADD COLUMN IF NOT EXISTS trial_capture boolean NOT NULL DEFAULT false;

CREATE TABLE public.job_photo_upload_reservations (
  photo_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  storage_bytes integer NOT NULL CHECK (storage_bytes > 0),
  trial_capture boolean NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 hour')
);
CREATE INDEX job_photo_upload_reservations_company_idx
  ON public.job_photo_upload_reservations(company_id, expires_at);
ALTER TABLE public.job_photo_upload_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_photo_upload_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_photo_upload_reservations TO service_role;

CREATE FUNCTION public.reserve_job_photo_upload(
  p_photo_id uuid,
  p_company_id uuid,
  p_project_id uuid,
  p_storage_path text,
  p_storage_bytes integer,
  p_company_limit bigint,
  p_project_limit integer,
  p_trial_capture boolean
) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  existing public.job_photo_upload_reservations%ROWTYPE;
  used_bytes bigint;
  used_photos integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_company_id::text, 8601));

  IF NOT EXISTS (
    SELECT 1 FROM public.projects AS p
    WHERE p.id = p_project_id AND p.company_id = p_company_id
      AND p.deleted_at IS NULL AND p.archived_at IS NULL
      AND (
        NOT p_trial_capture OR (
          p.status IN ('draft', 'recording', 'photos_added')
          AND NOT EXISTS (
            SELECT 1 FROM public.estimates AS e
            WHERE e.project_id = p.id AND e.company_id = p_company_id AND e.is_current
          )
        )
      )
  ) THEN
    RETURN 'project_unavailable';
  END IF;

  DELETE FROM public.job_photo_upload_reservations
    WHERE company_id = p_company_id AND expires_at <= now();

  SELECT * INTO existing FROM public.job_photo_upload_reservations WHERE photo_id = p_photo_id;
  IF FOUND THEN
    IF existing.company_id = p_company_id AND existing.project_id = p_project_id
      AND existing.storage_path = p_storage_path AND existing.storage_bytes = p_storage_bytes THEN
      RETURN 'existing';
    END IF;
    RETURN 'conflict';
  END IF;

  SELECT COALESCE(sum(bytes), 0), count(*) FILTER (WHERE project_id = p_project_id)
    INTO used_bytes, used_photos
    FROM (
      SELECT project_id, COALESCE(storage_bytes, 500000) AS bytes FROM public.photos
      WHERE company_id = p_company_id
      UNION ALL
      SELECT r.project_id, r.storage_bytes AS bytes
      FROM public.job_photo_upload_reservations AS r
      WHERE r.company_id = p_company_id AND NOT EXISTS (
        SELECT 1 FROM public.photos AS p WHERE p.id = r.photo_id
      )
    ) AS usage;

  IF used_photos >= p_project_limit THEN RETURN 'project_limit'; END IF;
  IF used_bytes + p_storage_bytes > p_company_limit THEN RETURN 'storage_limit'; END IF;

  INSERT INTO public.job_photo_upload_reservations
    (photo_id, company_id, project_id, storage_path, storage_bytes, trial_capture)
  VALUES (p_photo_id, p_company_id, p_project_id, p_storage_path, p_storage_bytes, p_trial_capture);
  RETURN 'reserved';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_job_photo_upload(uuid, uuid, uuid, text, integer, bigint, integer, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_job_photo_upload(uuid, uuid, uuid, text, integer, bigint, integer, boolean)
  TO service_role;

CREATE FUNCTION public.guard_job_photo_accounting()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.storage_bytes IS NOT DISTINCT FROM NEW.storage_bytes AND OLD.trial_capture = NEW.trial_capture
      AND OLD.storage_path = NEW.storage_path AND OLD.company_id = NEW.company_id
      AND OLD.project_id = NEW.project_id THEN RETURN NEW; END IF;
    IF OLD.storage_bytes IS NOT NULL OR OLD.trial_capture THEN
      RAISE EXCEPTION 'Reserved photo accounting cannot be changed';
    END IF;
  END IF;
  IF NEW.storage_bytes IS NULL AND NOT NEW.trial_capture THEN RETURN NEW; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.job_photo_upload_reservations AS r
    WHERE r.photo_id = NEW.id AND r.company_id = NEW.company_id AND r.project_id = NEW.project_id
      AND r.storage_path = NEW.storage_path AND r.storage_bytes = NEW.storage_bytes
      AND r.trial_capture = NEW.trial_capture AND r.expires_at > now()
  ) THEN RAISE EXCEPTION 'Photo accounting requires a valid upload reservation'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_job_photo_accounting
BEFORE INSERT OR UPDATE OF storage_bytes, trial_capture, storage_path, company_id, project_id
ON public.photos FOR EACH ROW EXECUTE FUNCTION public.guard_job_photo_accounting();
REVOKE EXECUTE ON FUNCTION public.guard_job_photo_accounting() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.trial_photo_estimate_runs (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  attempt_id text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '1 hour')
);
ALTER TABLE public.trial_photo_estimate_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trial_photo_estimate_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.trial_photo_estimate_runs TO service_role;

CREATE FUNCTION public.claim_trial_photo_estimate(
  p_company_id uuid,
  p_project_id uuid,
  p_attempt_id text,
  p_credits integer
) RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  existing public.trial_photo_estimate_runs%ROWTYPE;
  signup_balance bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.photos WHERE company_id = p_company_id AND project_id = p_project_id AND trial_capture
  ) AND NOT EXISTS (
    SELECT 1 FROM public.trial_photo_estimate_runs
    WHERE company_id = p_company_id AND project_id = p_project_id AND attempt_id = p_attempt_id AND expires_at > now()
  ) THEN RETURN 'standard'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.companies AS c
    WHERE c.id = p_company_id AND c.tier IN ('pro', 'business') AND c.stripe_subscription_id IS NOT NULL
      AND COALESCE(c.stripe_subscription_status, 'active') IN ('active', 'trialing', 'past_due')
  ) THEN RETURN 'standard'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_company_id::text, 8602));
  SELECT * INTO existing FROM public.trial_photo_estimate_runs WHERE company_id = p_company_id AND expires_at > now();
  IF FOUND THEN
    IF existing.project_id = p_project_id AND existing.attempt_id = p_attempt_id THEN RETURN 'trial'; END IF;
    RETURN 'busy';
  END IF;

  SELECT COALESCE(sum(l.remaining), 0) - COALESCE(max(c.credit_debt), 0) INTO signup_balance
  FROM public.companies AS c LEFT JOIN public.credit_lots AS l
    ON l.company_id = c.id AND l.source = 'signup' AND (l.expires_at IS NULL OR l.expires_at > now())
  WHERE c.id = p_company_id;
  IF signup_balance < greatest(1, p_credits) THEN RETURN 'credits'; END IF;

  INSERT INTO public.trial_photo_estimate_runs(company_id, project_id, attempt_id)
    VALUES (p_company_id, p_project_id, p_attempt_id)
  ON CONFLICT (company_id) DO UPDATE SET
    project_id = EXCLUDED.project_id, attempt_id = EXCLUDED.attempt_id, expires_at = EXCLUDED.expires_at;
  RETURN 'trial';
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_trial_photo_estimate(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_trial_photo_estimate(uuid, uuid, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_orphan_draft_projects()
RETURNS TABLE(deleted_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE candidate uuid;
BEGIN
  -- Signed and published attachments keep their original records and storage.
  -- The existing storage sweeper removes expired unreferenced objects.
  FOR candidate IN
    SELECT photo.id FROM public.photos AS photo
    WHERE photo.trial_capture AND photo.created_at < now() - interval '7 days'
      AND NOT EXISTS (SELECT 1 FROM public.estimate_photos ep WHERE ep.photo_id = photo.id)
      AND NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.cover_photo_id = photo.id)
    LIMIT 1000 FOR UPDATE OF photo SKIP LOCKED
  LOOP
    DELETE FROM public.photos AS photo WHERE photo.id = candidate
      AND NOT EXISTS (SELECT 1 FROM public.estimate_photos ep WHERE ep.photo_id = photo.id)
      AND NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.cover_photo_id = photo.id);
  END LOOP;

  RETURN QUERY WITH deleted AS (
    DELETE FROM public.projects AS p
    WHERE p.status IN ('draft', 'photos_added')
      AND p.created_at < now() - CASE WHEN p.status = 'draft' THEN interval '24 hours' ELSE interval '7 days' END
      AND NOT EXISTS (SELECT 1 FROM public.recordings r WHERE r.project_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.estimates e WHERE e.project_id = p.id)
      AND (p.status = 'draft' OR NOT EXISTS (SELECT 1 FROM public.photos ph WHERE ph.project_id = p.id))
    RETURNING 1
  ) SELECT count(*)::integer FROM deleted;
END;
$$;
