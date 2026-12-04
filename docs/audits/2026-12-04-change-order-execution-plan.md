# Change order execution plan

Proposed for development on December 4, 2026. The existing flow attaches numbered change orders to an accepted estimate, supports charges, credits and extra days, and includes approved changes in the contract total. This plan addresses the document history, first share and editor copy.

## 1. Show the contract amounts the client signed

Start in `lib/change-orders/load.ts`, `components/workspace/change-orders/change-order-editor.tsx`, `components/share/change-order-view.tsx` and `components/pdf/change-order-pdf.tsx`. The loader already reads the signed contract. The editor currently calculates the prior amount from the latest contract summary.

- Use the stored before and after amounts for an online signature on all three surfaces, even when the live summary is unavailable. Use the stored document amounts for subtotal, tax and total.
- For older signatures missing historical contract amounts, show the signed change amount and omit the unavailable before and after amounts. For approval recorded by the owner without a historical snapshot, identify the manual approval and distinguish the current contract balance from any historical amount.
- For pending changes, show the current approved contract and the projected result of this change alone. For declined changes, identify the declined proposal and keep its amount out of the approved contract.
- Add a regression case with a $10,000 contract, a signed $500 change and a later approved $200 change. The project should show $10,700. The first signed change should still show $10,000 and $10,500 in the editor, client link and PDF.

## 2. Make the first share reliable

Start in `lib/actions/change-order.ts`, `change-order-editor.tsx` and `change-order-share-sheet.tsx`. Today the sheet exposes the URL and can copy it before the server confirms the first share. A failed status update can leave the client looking at a draft.

- Use the existing title field as the short description of the change. Trim whitespace. Keep the reason optional. Allow unfinished drafts to autosave, including drafts with zero items. A titled change may have a positive, negative or zero total and may affect only the schedule.
- On the first share, focus the title and show an inline prompt when it is blank. Finish saving pending edits, then validate the persisted title and version on the server as part of the transition to sent. Once shared, prevent later edits from clearing the required title. Allow previously shared records with an empty title to be reopened and downloaded. Apply the rule when their editable content is next saved.
- Keep opening or closing the share sheet free of sending side effects. Until activation succeeds, withhold the usable URL. Handle copy link, copy message and open consistently. On a rejected save, stale version or failed activation, explain the failure and allow retry. Keep activation idempotent across double taps and concurrent tabs.
- Test clipboard permission denial and blocked popups separately from server failure. When the server has activated the link, offer manual copy or an ordinary open link. Preserve mobile browser user-gesture requirements.

## 3. Clarify the document and editing fields

- Give the editable title a persistent label, “Título da alteração”, and an example such as “Pintura adicional da garagem”. Label the second field “Motivo da alteração (opcional)” and the item section “Itens e créditos”. Make editable fields recognizable on touchscreens.
- Label the header amount “Valor deste aditivo” and use the signed direction of the amount for charges and credits. Distinguish the pre-tax subtotal, tax and total including tax wherever these appear. Use “Total do contrato se aprovado” for a pending proposal and “Total após este aditivo” for a signed document with historical totals.
- Render the estimate number and acceptance date together. Put the project and client on a separate line. Use a localized fallback for a system-generated untitled project while preserving user-entered project names. Label the project contact as the client and attribute a signature only to its recorded signer.
- Supply English, Portuguese and Spanish copy. Use the workspace language in the editor and the document language on the client link and PDF. Preserve the contract currency. Example in Portuguese: “Referente ao orçamento 0074, aceito em 20 de novembro de 2026”.

## 4. Verify before release

| Scenario | Acceptance |
| --- | --- |
| Multiple approvals, legacy signature, manual approval and declined proposal | Each surface shows the correct amounts and status for that document. A later approval never changes the amounts shown as signed. |
| Blank or whitespace title, title with zero items, credit, schedule-only change | Blank drafts save. First sharing requires a title. A titled zero-dollar or credit change can reach the client. |
| Taxable line plus a credit | Editor, client link and PDF agree to the cent on the impact, tax and contract total. |
| Autosave in flight, two browser tabs, retry after network failure | The version made available is the saved version. A first share produces one transition and one activity entry. |
| Desktop and phone, long names, English, Portuguese and Spanish | Fields remain identifiable, dates follow the chosen language, and the action bar leaves all content reachable. |

Run the focused Vitest suites for owner actions, editor, share sheet, contract totals, signing, public view and PDF. Run typecheck and the change order Playwright flow with development fixtures. Compare the actual editor, public link and generated PDF for the same signed and pending documents. Use desktop and mobile widths and check copy/open behavior in Chromium and WebKit. Record the test results and visual evidence before requesting release.

Previous review baseline: 222 focused tests passed across 15 files. Those results predate the proposed changes.
