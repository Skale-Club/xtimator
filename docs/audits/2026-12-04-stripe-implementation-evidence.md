# Stripe launch work verification

December 4, 2026. Execution of [XTM-168](https://app.notion.com/p/42cb7a686121815ea3a4f0fc2050698f) from `8415bed1`.

## Development evidence

- Rehearsed the initial migration set in a rolled-back transaction on the verified Xtimator Supabase development pooler. Applied and read back all five migration versions `20261204121000`, `20261204123000`, `20261204124000`, `20261204125000` and `20261204126000`. Confirmed the Stripe event claim function and reconciliation report are unavailable to the authenticated browser role.
- Seven Stripe sandbox scenarios passed with the hosted annual Checkout in Chromium. Verified one-off credit delivery, duplicate events, lost provider response, partial then full refund, 3DS recovery, confirmed expiration before an interval switch, and credit delivery exactly once when the invoice precedes Checkout. This 42.4-second run used official Stripe Events and locally constructed signatures.
- The separate sandbox run through the authenticated Stripe CLI listener passed the seven enabled cases in 33.8 seconds. The raw forwarded HTTP request reached the actual webhook handler, which recorded the event and left one credit grant. This run omitted the Chromium case. Test fixture cleanup succeeded.
- PGlite verification covers verified event scope, locking and role grants, account deletion review, uncollectible invoice replacement, durable invoice send and per-recipient receipt records.

## Production setup evidence

- Created and read back the active management-only Stripe Customer Portal configuration, tagged for Xtimator. It allows invoice history, payment-method changes and cancellation at period end without proration. Plan changes are disabled in this configuration. The existing default was preserved.
- The live Stripe account accepted the Connect account list request and returned no accounts. Xtimator's stored OAuth Client ID failed validation. The OAuth settings page required Stripe Dashboard sign-in. Onboarding and the connected-account callback remain unverified.

## Remaining acceptance

The physical iOS and Android journeys, actual receipts to controlled inboxes, a real customer's first positive-value sale and resulting payout, and a Connect merchant's genuine settlement require separate evidence. Use the [Stripe rollout runbook](../runbooks/stripe-payment-launch.md) to record the commercial gates per flow.
