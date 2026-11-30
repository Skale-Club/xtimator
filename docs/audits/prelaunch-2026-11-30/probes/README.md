# Pre-launch defect reproduction

Run this command from the repository root.

```powershell
node docs/audits/prelaunch-2026-11-30/probes/run.mjs
```

The isolated Vitest configuration uses one worker and skips the repository's environment loader. The React probes exercise the real capture popup and its progress UI with simulated media, file upload, and generation responses. The action probe calls the real `getAttemptOutcome` with simulated journal rows. The SMS probe calls the real Twilio route with signature verification mocked at the boundary and a simulated failed database update. Each passing probe confirms the described defect on the checked-out revision. Actual device recording, storage writes, queue execution, signatures and provider responses need separate evidence.

The parent independently reran all six assertions; `validation.json` is the final combined result. The original five-assertion delegated run is retained in `results.json`.
