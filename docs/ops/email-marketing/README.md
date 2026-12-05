# Xtimator email marketing in Xphere

[Campaign copy and schedule](./campaigns.json) · [Portuguese copy](./locales/pt.json) · [Spanish copy](./locales/es.json) · [Email renderer](./render.mjs) · [Delivery policy reference](./delivery-policy.mjs)

Xphere owns campaign configuration, enrollment, scheduling, suppression, reporting, and sending for Xtimator marketing. The 16 emails exist in English, Brazilian Portuguese and Spanish. All 48 templates are saved as drafts in the **Xtimator** organization, in the folders `Xtimator · EN`, `Xtimator · PT-BR` and `Xtimator · ES`. Each catalog entry records the template ID for its language. The operating brief is saved in Projects. Native enrollment and delivery remain pending. The Campaigns screen requires a tenant Resend connection before it enables Email. Xtimator supplies lifecycle facts through its existing CRM sync. Account creation, receipts, security messages, and estimates sent to a contractor’s clients use their existing transactional paths. [Xphere email drafts](https://xphere.app/o/aa2af131-ded1-454c-a404-cfc39fb34cba/settings/email-templates) · [Xphere project](https://xphere.app/projects/4041277f-fe7b-482a-b974-ca096cf99571)

Enroll opted-in US service business owners or approved billing owners. The language comes from the owner's own onboarding choice: Xtimator stores it in `companies.owner_language` (`en`, `pt` or `es`) and the CRM sync sends it to Xphere as the custom field `xtimator_language`. Route each recipient to the template of that language. Leads without a workspace use the language of the surface where they subscribed, and English when none is recorded.

## Sending order

Each day is elapsed time from eligibility, except editorial sends. Use **10:00 a.m. on a business day in the recipient’s time zone**, with **America/New_York** as the fallback for a confirmed US audience. Roll weekend due dates forward. After spacing or time-zone adjustments, reevaluate the step before sending.

| Campaign | Start | Order | Stop or hand off | Measure |
| --- | --- | --- | --- | --- |
| Lead nurture | Opt-in recorded, no workspace | D0 walkthrough · D3 scope checklist · D7 start one estimate | Signup hands off to First estimate | Workspace creation |
| First estimate | Owner has a workspace and no first estimate | D1 create · D4 walkthrough · D9 manual estimate | First estimate hands off to First share | First estimate created within 14 days |
| First share | First estimate recorded and no known share | D2 link or PDF · D6 client message | First confirmed share | First share within 14 days |
| Free to Pro | Introductory AI credits exhausted, eligible Free owner active in the past 30 days | D2 Free and paid options · D9 compare Pro | Paid starts, credit balance recovers, or offer eligibility changes | Paid subscription within 30 days |
| Paid plan adoption | Pro or Business starts | D2 company profile · D7 job photos | Paid access ends | First post-upgrade estimate shared |
| Reactivation | Previously active owner reaches 30 days without a qualifying product action | D0 return · D7 checklist | Activity resumes | Qualifying workspace activity within 14 days |
| Tips and product news | Approved monthly issue or relevant released feature | One send per issue · combine a release with the monthly issue if both are due in the same 30 days | Issue expires or is delivered | Guide clicks and relevant feature adoption |

Use one active lifecycle campaign per recipient. When eligible journeys overlap, use this order: Paid plan adoption → First share → First estimate → Free to Pro → Reactivation → Lead nurture → editorial. A conversion can start the next journey immediately, while its first send still respects the global spacing. End ineligible journeys immediately. If a higher-priority lifecycle journey interrupts a still-eligible one, pause the lower-priority journey and resume from the next unsent step after eligibility is rechecked. Record reactivation only once per inactivity episode and wait at least 90 days between reactivation enrollments for a recipient.

Space marketing sends at least **72 hours** apart and limit them to **two in a rolling seven days**. Skip an editorial issue if lifecycle activity or the global cap pushes it past seven days. Drop delayed lifecycle steps when they are more than seven days overdue. If multiple steps become due together, send the earliest fresh step and schedule the next one after the spacing window. Reevaluate the business-hour window and eligibility after every reschedule.

## Audience and events

| Signal | Source and state |
| --- | --- |
| Marketing subscription | Capture an affirmative choice with source, timestamp, locale, and version. Use the Xphere marketing subscription state for dispatch. For Xtimator account holders, match a verified owner email and stable workspace ID. |
| Workspace created or updated | The CRM sync already defines `company.created` and `company.updated`. Company creation can also come from an administrator. Apply marketing eligibility and exclude demo, test, and internal workspaces. |
| Estimate created | The CRM sync already defines `estimate.created`. Preserve the first reliable timestamp durably. Verify that manual and AI creation paths emit equivalent facts before enabling the journey. |
| Estimate shared | The CRM sync already defines `estimate.sent` but it only covers a recorded send. A link copied outside the app or a PDF downloaded is intent to share. Use either as a stop signal when recorded, and keep the First share sequence disabled until those paths can suppress it reliably. |
| Paid starts or ends | The CRM sync already defines `subscription.updated`. Check the actual current tier and eligibility. On a paid transition, end acquisition campaigns and dedupe paid onboarding to the subscription cycle. |
| Introductory AI credits exhausted | Add a dedicated transition backed by the credit state. Verify the current balance and purchase eligibility before sending. A Free tag, the CRM Churned stage, and the legacy `trial.expired` event cannot establish this condition. |
| Product inactivity | Track the latest qualifying workspace action and calculate 30 days from that timestamp. Use first-party actions such as estimate creation, edits or sharing. Email opens are excluded. |
| Unsubscribe, bounce, complaint, reply | Update Xphere suppression before the next send. Unsubscribe, hard bounce and complaint suppress all marketing mail to that address. A reply pauses automated mail and routes to the monitored Xtimator mailbox. A fresh legitimate subscription may restore an unsubscribe decision. An admin must resolve bounce or complaint suppression before resuming. |

The existing CRM mirror carries a **last event** value and a state snapshot. Keep separate, monotonic milestones and a deduplicated event ledger for automation. Backfill can populate state. Enrollment requires a current subscription and a fresh qualifying transition or an explicitly approved cohort. Ignore demo and development events. Pass only workspace or owner reference, verified destination, timestamps, plan eligibility and activity milestones. Keep client names, estimates, recordings, photos and payment details out of the marketing audience.

## Xphere automation

1. **Ingest** authenticated events in the Xtimator organization. Deduplicate delivery IDs and update each milestone once. Out-of-order events may fill historical milestones, while stale snapshots cannot change newer eligibility or consent.
2. **Enroll** the verified owner after checking subscription, locale, source, suppression, campaign priority and prior enrollment. Use one address-level send history across workspaces and atomic claims. Use a stable CRM identity for leads and link it to the verified workspace owner on signup.
3. **Schedule** the next email using its day offset, the quiet window and global limits. Use a durable job that can be paused. Editorial sends require a specific approved issue, audience and release link.
4. **Recheck** current consent, recipient, campaign eligibility and caps immediately before sending. Use a unique key for recipient + journey episode or editorial issue + email version. Claim once, transmit with the same provider idempotency key on retries, and reconcile ambiguous results before retrying.
5. **Record** the provider message ID, delivery time, response and suppression status. Cancel queued steps on exit. Retry transient errors with backoff. Pause the journey if consent, suppression, callback or delivery status cannot be resolved.

Keep marketing copy in Xphere. Use the tenant's verified Resend connection and a separate marketing sender identity. Before connecting a template to a workflow, confirm that the chosen send action supplies the legal footer, suppression callbacks and a text alternative. Confirm that Xphere's scheduler can use the recipient time zone and read the latest product state and send history. Hold any journey whose required check cannot be enforced at dispatch.

The local decision function is an executable reference for the Xphere dispatcher. It checks the recipient and episode, deduplication, frequency, time zone and expiration. It returns a hold, skip, schedule, or claim decision using synthetic input. The dispatcher must still supply durable history, acquire the claim atomically, order due steps, and perform delivery in Xphere.

```powershell
node --test docs/ops/email-marketing/delivery-policy.test.mjs
```

## Templates and footer

Every email has a subject, inbox preheader, headline, short body and one primary CTA with stable campaign attribution. The optional callout gives a concrete example. The design has a full-width navy header with the Xtimator logo (`public/email/xtimator-logo-white.png`), a two-tone brand stripe, and the content in a 600 px column on the mail client's own background, with no card or outer frame. The markup is a single Xphere `html` block, tables with inline styles only, so the Xphere sanitizer keeps it unchanged. Each template document sets `frame: "none"` and `lang` (`en-US`, `pt-BR` or `es-US`). Every template also has a plain-text version. Translations use the same names as the app's own interface in each language (for example *Plano e cobrança* and *Plan y facturación*).

The templates carry no postal address. Each one places its own unsubscribe link with the reserved token `{{unsubscribe_url}}`, which Xphere fills on marketing sends. When a template has that token, Xphere's footer adds only the organization address, in the template's language; configure that address in the Xtimator organization before live sends, since CAN-SPAM requires it. Configure one-click unsubscribe headers and verify opt-out from a controlled inbox, including across active and scheduled campaigns. [FTC CAN-SPAM guide](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business) · [Gmail sender guidelines](https://support.google.com/mail/answer/81126)

Add SPF, DKIM and DMARC for the sending identity and verify alignment in the test message headers. Route replies to a monitored Xtimator mailbox. Attribute by stable `utm_source=xphere`, `utm_medium=email`, campaign ID and template ID. Use clicks, replies, product conversions, bounces, complaints and opt-outs for reporting. Avoid decisions based on opens.

## Build previews and handoff files

```powershell
node docs/ops/email-marketing/render.mjs <output-directory>
```

Open `index.html` for the local preview, with an email and language picker and desktop and 375 px views. Each language folder (`en/`, `pt/`, `es/`) has an HTML body and a text body per email. `xphere-templates.json` is the handoff manifest: one entry per email and language with the Xphere template ID, folder, name, subject, preheader and the template document, plus the campaign metadata. The renderer checks subject and preheader length, unique subjects and that every language has the same structure as English.

## Pilot and release

- Confirm the sender connection in the Xtimator organization, the monitored reply mailbox and the live native unsubscribe mapping.
- Start with First estimate and First share for test accounts under the team's control. Exercise a signup, estimate creation, share, reply, unsubscribe and duplicate event. A delayed step must skip after its exit condition.
- Inspect HTML and text on phone-width and desktop Gmail, Outlook and Apple Mail. Check the received sender headers, mobile CTA, product links, unsubscribes, replies and suppression. Confirm each received email against the Xphere delivery history.
- Release to a small, explicitly approved subscribed cohort after the controlled test. Expand in the order Lead nurture, Paid plan adoption, Free to Pro, Reactivation, then editorial as their data becomes available. Hold live sends for any journey with incomplete milestones or suppression. On a complaint or unexpected enrollment during the pilot, pause the affected campaign and inspect the contact's eligibility and send history before resuming.
- Confirm live release links before sending product updates. Update customer-facing documentation when application behavior changes.
