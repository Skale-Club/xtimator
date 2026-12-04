# Recover a signed document during the pilot

## Rehearse with a controlled recipient

1. Sign a synthetic estimate and change order. Save their signed PDFs and record the document IDs and signing times in the restricted pilot evidence. Confirm the recipient sees the signed-document download immediately after signing. Confirm receipt arrival separately in the controlled inbox.
2. In development, exercise an expired estimate share link, a changed estimate share password from a fresh browser session, a rotated link where supported, and a changed client email. Repeat the authenticated download for each scenario. Test a signed change order after an email change and any applicable public access change. Use a signed-out session and an unrelated company account to verify that neither can retrieve an owner download by document ID.
3. Sign in as an authorized member of the document's company. Open the original estimate or change order in the workspace and use its PDF download. The authenticated workspace routes are `GET /api/estimates/[id]/pdf` and `GET /api/change-orders/[id]/pdf`. Use the document ID from the workspace and leave the `token` query parameter out of these requests.
4. Confirm the recovered PDF shows the expected signed document, including the signature, signing time, totals and evidence. Compare its contents with the original signed download. If the document or evidence cannot be verified, escalate the recovery instead of distributing a newly rendered unsigned document.
5. Verify the requester's identity using the established customer contact channel and provide the recovered PDF through the verified channel. Record the document ID, operator, time, scenario, verification method and result in the restricted pilot evidence. Keep addresses, passwords, share URLs, signature images and PDFs out of operational logs and pilot status notes.

## Reconcile receipt dispatch

- `pending` means the outbox can still attempt dispatch. Use the age, attempts and last issue to identify a delayed or retryable receipt.
- `sent` with a provider message ID means provider acceptance. Confirm inbox arrival independently in the controlled inbox. Reconcile historic `sent` rows with a missing provider ID as unverified.
- `skipped` means the receipt could not be sent to the bound recipient under the current access or suppression checks. `failed` means the retry limit was reached or the delivery window closed. Use the authenticated PDF recovery for a confirmed requester in either case.
- Before rolling out a change to the receipt email body, reconcile older receipts with attempted sends. A provider can reject a replay if the original send used the same key with a different payload. Retain the original key and use the authenticated recovery procedure for an ambiguous delivery. Coordinate any change to signing or dispatch availability with the release owner.

Keep receipt diagnostics in authorized channels. Public share links retain their existing access checks.

On an authorized signed share, the public page shows only whether the email is queued, the email service accepted it, or email delivery is unavailable. Reload the page to refresh the status. Keep using the signed PDF download while a receipt is queued.
