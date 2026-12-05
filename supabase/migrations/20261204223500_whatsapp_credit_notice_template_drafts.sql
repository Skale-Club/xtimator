-- Seed review-ready Meta Utility template drafts for low and exhausted credit
-- balance notices. These rows are deliberately unapproved and unbound at the
-- send layer until the runtime payload is updated and a controlled pilot is
-- explicitly authorized.
--
-- Idempotency is (template_name, language_code). Existing rows, especially
-- Meta-approved rows, are never overwritten by this seed.

INSERT INTO public.whatsapp_notification_templates (
  event_category,
  event_type,
  template_name,
  language_code,
  status,
  variables_schema,
  body_text,
  quick_reply_count
)
SELECT
  seed.event_category,
  seed.event_type,
  seed.template_name,
  seed.language_code,
  'draft',
  seed.variables_schema::jsonb,
  seed.body_text,
  0
FROM (VALUES
  ('billing', 'quota.80pct', 'owner_credit_balance_low', 'en_US',
   '[{"label":"Company name","example":"Northstar Plumbing"},{"label":"Remaining credits","example":"150"}]',
   'Xtimator credit balance for {{1}}: {{2}} credits remain.'),
  ('billing', 'quota.80pct', 'owner_credit_balance_low', 'pt_BR',
   '[{"label":"Company name","example":"Hidráulica Estrela do Norte"},{"label":"Remaining credits","example":"150"}]',
   'Saldo de créditos da Xtimator para {{1}}: restam {{2}} créditos.'),
  ('billing', 'quota.80pct', 'owner_credit_balance_low', 'es',
   '[{"label":"Company name","example":"Fontanería Estrella del Norte"},{"label":"Remaining credits","example":"150"}]',
   'Saldo de créditos de Xtimator para {{1}}: quedan {{2}} créditos.'),
  ('billing', 'quota.exhausted', 'owner_credit_balance_exhausted', 'en_US',
   '[{"label":"Company name","example":"Northstar Plumbing"},{"label":"Remaining credits","example":"0"}]',
   'The Xtimator credit balance for {{1}} is exhausted. With {{2}} credits remaining, the WhatsApp assistant is paused.'),
  ('billing', 'quota.exhausted', 'owner_credit_balance_exhausted', 'pt_BR',
   '[{"label":"Company name","example":"Hidráulica Estrela do Norte"},{"label":"Remaining credits","example":"0"}]',
   'O saldo de créditos do Xtimator para {{1}} acabou. Com {{2}} créditos restantes, o assistente do WhatsApp está pausado.'),
  ('billing', 'quota.exhausted', 'owner_credit_balance_exhausted', 'es',
   '[{"label":"Company name","example":"Fontanería Estrella del Norte"},{"label":"Remaining credits","example":"0"}]',
   'Se agotó el saldo de créditos de Xtimator para {{1}}. Con {{2}} créditos restantes, el asistente de WhatsApp está en pausa.')
) AS seed(event_category, event_type, template_name, language_code, variables_schema, body_text)
WHERE NOT EXISTS (
  SELECT 1
  FROM public.whatsapp_notification_templates existing
  WHERE existing.template_name = seed.template_name
    AND existing.language_code = seed.language_code
);
