# WhatsApp owner templates and activation

Messages the platform starts on its own, outside the owner's 24-hour customer-service window, must be approved templates (Meta error 131047 otherwise). The end client never receives WhatsApp from the bot's number: estimates reach clients by SMS and email only.

Use this copy to prepare templates for Meta review. The admin composer supports body-only templates. Create the welcome template with its quick-reply button in Meta WhatsApp Manager.

Rules the bodies already follow: category UTILITY, no leading or trailing variable, sequential `{{n}}`, no promotional wording, no newlines inside a variable value. One template name carries all three languages (pt_BR, en_US, es).

| Template | Used for | Variables |
|---|---|---|
| `owner_estimate_update` | estimate.viewed, accepted, declined, expired | `{{1}}` title, `{{2}}` detail |
| `owner_billing_alert` | payment.received, quota.exhausted, trial.expiring_3d | `{{1}}` title, `{{2}}` detail |
| `owner_credit_balance_low` | quota.80pct | `{{1}}` company name, `{{2}}` remaining credit count |
| `owner_credit_balance_exhausted` | quota.exhausted | `{{1}}` company name, `{{2}}` remaining credit count |
| `owner_update` | generic re-open; fallback when a free-form owner message gets 131047 or 131049 | `{{1}}` short summary |
| `owner_welcome_start` | first proactive message after onboarding | No body variables. One quick-reply button |

Language codes: `pt_BR`, `en_US`, `es`. The language is the owner's (company default through the language cascade, English fallback).

## owner_estimate_update

Category: UTILITY. Why: a transactional status update about an estimate the owner created, triggered by the client's action on it.

- **pt_BR**: `Xtimator: {{1}}. {{2}} Abra o app para ver os detalhes.`
- **en_US**: `Xtimator: {{1}}. {{2}} Open the app to see the details.`
- **es**: `Xtimator: {{1}}. {{2}} Abre la app para ver los detalles.`

Examples: `{{1}}` = `Estimate viewed`, `{{2}}` = `Johnson opened your Kitchen remodel estimate.`

## owner_billing_alert

Category: UTILITY. Why: account and billing status about the owner's own subscription (payment received, credits used up, trial ending).

- **pt_BR**: `Xtimator, aviso da conta: {{1}}. {{2}} Veja os detalhes em Configurações, Cobrança.`
- **en_US**: `Xtimator account notice: {{1}}. {{2}} See the details in Settings, Billing.`
- **es**: `Xtimator, aviso de cuenta: {{1}}. {{2}} Consulta los detalles en Ajustes, Facturación.`

Examples: `{{1}}` = `Trial ends in 3 days`, `{{2}}` = `Pick a plan to keep creating estimates.`

## owner_update

Category: UTILITY. Why: a one-line status message about the owner's own work in the product, sent only because they started or asked for it (for example the estimate they were drafting). It reopens the conversation so the owner can reply.

- **pt_BR**: `Xtimator: {{1}} Responda por aqui para continuar.`
- **en_US**: `Xtimator: {{1}} Reply here to continue.`
- **es**: `Xtimator: {{1}} Responde por aquí para continuar.`

Example: `{{1}}` = `Estimate confirmation expired: send a new audio, text or photo to create a fresh estimate.`

Note: `{{1}}` is followed by literal text, so the "cannot end with a variable" rule passes. The summary is capped at 200 characters (`summaryVariable` in `lib/notifications/whatsapp-registry.ts`).

## Credit balance notices (drafts)

Migration `20261204223500_whatsapp_credit_notice_template_drafts.sql` seeds one `draft` row for each name and locale. The rows bind the low-balance name to `quota.80pct` and the exhausted name to `quota.exhausted`; they do not become sendable until a matching template is approved and the notification runtime supplies these values in the declared order.

Both templates are intended for Meta's **UTILITY** category. They have a body only: no header and no buttons. Both use exactly two body variables, with the company name first and the remaining credit count second. Counts are sent as strings (for example, `"150"` and `"0"`). The migration is idempotent by template name and locale and does not update existing rows, including approved rows.

| Name | Locale | Body | Example values (`{{1}}`, `{{2}}`) |
|---|---|---|---|
| `owner_credit_balance_low` | `en_US` | `Xtimator credit balance for {{1}}: {{2}} credits remain.` | `Northstar Plumbing`, `150` |
| `owner_credit_balance_low` | `pt_BR` | `Saldo de créditos da Xtimator para {{1}}: restam {{2}} créditos.` | `Hidráulica Estrela do Norte`, `150` |
| `owner_credit_balance_low` | `es` | `Saldo de créditos de Xtimator para {{1}}: quedan {{2}} créditos.` | `Fontanería Estrella del Norte`, `150` |
| `owner_credit_balance_exhausted` | `en_US` | `The Xtimator credit balance for {{1}} is exhausted. With {{2}} credits remaining, the WhatsApp assistant is paused.` | `Northstar Plumbing`, `0` |
| `owner_credit_balance_exhausted` | `pt_BR` | `O saldo de créditos do Xtimator para {{1}} acabou. Com {{2}} créditos restantes, o assistente do WhatsApp está pausado.` | `Hidráulica Estrela do Norte`, `0` |
| `owner_credit_balance_exhausted` | `es` | `Se agotó el saldo de créditos de Xtimator para {{1}}. Con {{2}} créditos restantes, el asistente de WhatsApp está en pausa.` | `Fontanería Estrella del Norte`, `0` |

### Review and controlled pilot

1. Apply the migration through the normal manual database migration process. Confirm all six rows appear as `draft`, with the intended event, locale, body, two ordered examples, and zero quick replies. Existing rows are left intact by the migration.
2. An operator may use **Admin → Inbox → Settings → Templates** to inspect or edit the drafts. Submitting or importing templates contacts Meta; do not do either until the copy has been reviewed and the owner has authorized Meta submission. After authorization, submit each locale/name to Meta as UTILITY, body-only, and track the resulting pending/approved/rejected status in this panel or through the signed Meta status webhook. Record any rejection reason and revise/resubmit only after copy review.
3. The credit-notice path supplies the company name and remaining credit count. The general notification dispatcher excludes these templates. Outside the reply window, delivery requires an approved Utility variant and rechecks its status and category with Meta. An unavailable or paused template leaves the in-app notice available.
4. Once the variants are approved, use **Admin → Integrations → Billing → Plan access** to enable **Charge credits per delivered WhatsApp reply** for the authorized pilot. Keep the company/owner phone allowlist and verify the owner's WhatsApp consent. Test both balance notices, locale fallback, a delivered or read reply, a failed delivery, and duplicate receipts. Keep the rollout restricted until the owner reviews the evidence.

The application release uses the quota and reply-billing migrations before the new app starts. Apply `20261204224000_require_server_photo_storage_uploads.sql` after that app is healthy so the previous version can still write photos during the rollout. The WhatsApp metering switch starts off and can be enabled separately.

## owner_welcome_start

Request UTILITY review as a follow-up to the owner's Xtimator setup and explicit WhatsApp consent. Configure one quick-reply button at index 0. The send attaches the stable payload `xtimator_welcome_start`.

| Locale | Body | Quick reply |
|---|---|---|
| `en_US` | Welcome to Xtimator. Your account is ready. Reply here to learn how to create an estimate by sending a voice message or photos of a job. | Get started |
| `pt_BR` | Boas-vindas à Xtimator. Sua conta está pronta. Responda por aqui para aprender a criar um orçamento enviando um áudio ou fotos do serviço. | Começar |
| `es` | Te damos la bienvenida a Xtimator. Tu cuenta está lista. Responde aquí para aprender a crear un presupuesto enviando un audio o fotos del trabajo. | Empezar |

## Activation

The production runtime starts with WhatsApp effects disabled. Configure `WHATSAPP_ROLLOUT=pilot` in Coolify when the pilot is authorized and add the explicit company and owner phone pairs to `WHATSAPP_PILOT_RECIPIENTS`. The value is a comma-separated list of `company-uuid:+15550000000` pairs. Use pilot-owned customer email and SMS destinations. A phone link by itself does not enroll a company in the pilot. Setting `WHATSAPP_ROLLOUT=off` pauses new effects after the runtime reload while the signed webhook can still retain inbound evidence and reconcile statuses.

1. In **Admin → Integrations → WhatsApp**, configure the Meta access token, business account ID, phone number ID and public display number in E.164 format. Give the token the `whatsapp_business_management` permission to import templates. [Meta template management](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/)
2. Author the variants above in the same WABA and submit them for Meta approval. Configure template names for English, Portuguese and Spanish in **WhatsApp welcome**. Add a video URL for each locale when the video is ready. The first-contact flow gives usage guidance in locales without a video.
3. Open **Admin → Inbox → Settings → Templates**, choose **Import from Meta**, enter the approved name and exact locale, and choose the notification event. Import one binding per event and locale. The same approved Meta variant can back several events. Use **No notification event** for `owner_welcome_start` and `owner_update`. The activation panel tracks missing bindings and welcome variants.
4. With an owner-controlled phone, verify Google onboarding with and without a verified phone, the welcome template and quick reply, three welcome messages, and an audio-to-estimate flow. Also verify a proactive estimate update outside the reply window and opt-out from Notifications.

## Wiring

- Event to template mapping and language variants: `lib/notifications/whatsapp-registry.ts`.
- 24-hour window and 131047/131049 fallback: `lib/whatsapp/owner-send.ts` (`sendOwnerWhatsApp`).
- Opt-in (`whatsapp_opt_in_at`) is enforced upstream in `lib/notifications/preferences.ts`.
- Notifications resolve approved exact event bindings in `whatsapp_notification_templates`, preferring the owner's locale and falling back to an approved English binding.
- Welcome requires an approved variant in its configured locale. Its first-contact sequence resumes at the first unsent step when the same phone messages again.
- If a first-contact send loses its provider outcome, open the company's **Inbox Settings → Accounts** entry after the five-minute lease expires. Check the indicated step and phone with Meta or the owner, then choose **Confirmed sent** or **Confirmed unsent**. The next inbound resumes from the recorded step.
- For an uncertain proactive welcome template, use **Welcome template delivery** in the same account after the lease expires. A confirmed unsent template can retry through the next onboarding or explicit opt-in trigger.
