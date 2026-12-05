-- The language the owner chose for themselves in onboarding ("Which language
-- would you like to use Xtimator in?"). It drives owner-facing marketing email
-- (Xphere custom field xtimator_language).
--
-- default_estimate_language is NOT this: it is the estimate/document default,
-- stores English as NULL and can be changed in Settings for client documents.
-- This column keeps the owner's own choice explicit, English included.

ALTER TABLE public.companies
  ADD COLUMN IF NOT EXISTS owner_language text NOT NULL DEFAULT 'en';

ALTER TABLE public.companies
  DROP CONSTRAINT IF EXISTS companies_owner_language_check;

ALTER TABLE public.companies
  ADD CONSTRAINT companies_owner_language_check
  CHECK (owner_language IN ('en', 'pt', 'es'));

COMMENT ON COLUMN public.companies.owner_language IS
  'Language the owner chose in onboarding (en|pt|es). Owner-facing marketing email language; not the estimate document default.';

-- Backfill: before this column, the onboarding choice was persisted only as
-- default_estimate_language (pt|es, English stored as NULL).
UPDATE public.companies
SET owner_language = default_estimate_language
WHERE default_estimate_language IN ('pt', 'es')
  AND owner_language = 'en';

NOTIFY pgrst, 'reload schema';
