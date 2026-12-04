# Operating the Stripe payment rollout

The release has separate controls for Xtimator subscriptions and for Stripe Connect invoices. Review the current decision and evidence in [XTM-168](https://app.notion.com/p/42cb7a686121815ea3a4f0fc2050698f).

## Keep subscription management available during a pause

Open Admin → Integrations → Billing. Set Xtimator sales to **Closed**, **Pilot** with explicit company IDs, or **Open**. This setting is checked when a user starts a purchase. When a company is outside the sales scope, the Stripe Customer Portal must use the dedicated active configuration with `metadata.app=xtimator` and `metadata.scope=management`. Enable invoice history, payment method updates and cancellation at period end with no proration. Keep plan changes disabled in this configuration. Check the separate configuration and the existing default in Stripe before cutover.

When pausing new sales, first close the in-app control. In Stripe, review open hosted Checkout Sessions for the affected Xtimator companies. Check the company, product, payment status and session before expiring an outstanding session. Recheck completed or processing sessions and reconcile the original attempt. A hosted checkout can remain payable until Stripe confirms expiry. Keep recurring subscriptions, payment events, the management portal, refunds and the recovery jobs available during the pause.

Connect issuance is controlled independently. Use Client payments open and the existing per-company control. Keep issued invoices and webhook consumption available while new issuance is paused. Follow the current [Connect setup](../STRIPE-CONNECT-OWNER-SETUP.md).

## Find a payment that needs attention

Admin → Billing shows the last completed Stripe comparison, outstanding local attempts and unprocessed event references. The payment recovery job runs every five minutes. The daily provider comparison checks recent Stripe events, purchased-credit ledger entries and the current status of locally mapped subscriptions. It stores a checkpoint and looks back across overlapping windows. A failed run leaves the previous checkpoint in place.

1. Open the same Stripe environment and account as the report. A Connect invoice is issued on the account stored with that invoice.
2. Find the Stripe event, payment, invoice or checkout using its reference. Compare amount, currency, company and expected effect with the app. If a payment event failed before local fulfillment, resolve the underlying mapping or configuration first.
3. Resend the original event from Stripe when available. Never re-create a payment to retry delivery. If Stripe no longer retains the event, review the official payment and local ledger before correcting anything.
4. An uncollectible invoice still reserves the corresponding obligation. Release it for reissue only after Stripe confirms void. A successful replacement must refer to the same current contract value. For an unresolved Connect email, inspect the issuing invoice and the provider delivery record before authorizing a resend.
5. Record each decision and redacted reference. Reconcile top-up disputes through support while the owner determines the credit treatment. Monitor connected-account payout failures and disputes in the Stripe Dashboard during the pilot.

## Release evidence

Before staging financial activation, rehearse the additive migrations, confirm service-role permissions and inspect unresolved operations. Follow the project's GitHub Actions and Coolify deployment procedure. Verify the production SHA, schema, Inngest sync, five-minute recovery and subsequent daily reconciliation.

Sandbox acceptance uses the Xtimator Stripe account in test mode, development data, and an actual provider callback and controlled recipient for the complete pilot. The automated suite that retrieves official Stripe events and signs the requests locally is additional evidence. Record actual mobile browser, email and payout results separately. Production observation uses an authorized real sale or contracted service. Retain the original financial records if sales close or the code is rolled back.
