-- Company default for new offers. Issued estimates keep their stored dates
-- and zones when the business changes this setting.
ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS default_offer_time_zone text
  NOT NULL DEFAULT 'America/New_York';

COMMENT ON COLUMN public.companies.default_offer_time_zone IS
  'IANA calendar zone copied to each newly created estimate when its validity is calculated.';

ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_default_offer_time_zone;
ALTER TABLE public.companies ADD CONSTRAINT companies_default_offer_time_zone CHECK (
  default_offer_time_zone IN (
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
    'America/Los_Angeles', 'America/Anchorage', 'America/Adak', 'Pacific/Honolulu',
    'America/Puerto_Rico', 'Pacific/Guam', 'Pacific/Pago_Pago'
  )
);
