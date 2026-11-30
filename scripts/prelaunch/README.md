# PostgreSQL concurrency verification

With repository dependencies installed, set `DEV_DATABASE_URL` in the current shell to the Xtimator Supabase **development session-pooler** connection for port `5432`. Run from the checkout that contains the candidate migrations.

```sh
node scripts/prelaunch/verify-concurrency.mjs
```

The script pins the development hostname and project user and verifies TLS with `tests/fixtures/supabase-dev-root.crt`. It creates one generated `qa_prelaunch_…` schema with synthetic fixtures. It reads the checked-in migrations, qualifies their objects in that schema, substitutes a scratch identity function, and omits the PostgREST reload notification. The migrations retain their grants to the existing development roles.

The script observes blocking from PostgreSQL before either transaction commits. It checks both orderings of photo insertion and cancellation, concurrent processing of one Twilio MessageSid, and rollback and replay after a forced audit failure. Success prints four `PASS` lines and removal of the scratch schema. If the process loses the connection during cleanup, use the printed schema name to locate this run's scratch data.
