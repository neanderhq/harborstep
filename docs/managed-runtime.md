# Harborstep managed runtime

Harborstep is an operator-managed onboarding workspace. An internal lead signs in, creates a plan, and launches a project. A customer contact receives an invitation and signs in with that verified address. The contact sees only projects they joined and tasks currently assigned to them. Internal attachments and internal-task comments stay private. Go-live requires every task to be complete. Deadlines and reminder dates use UTC.

## Bindings

The Compose declaration requests a managed database, public origin, generated
session secret and private storage for each deployment. The template initializer
applies the schema before seeding. Fresh staging qualification still requires
the native managed identity and email ports, a managed reminder handler, and
headless certification.

| Binding | Contract |
| --- | --- |
| `HARBORSTEP_ORIGIN` | Public HTTPS origin without a path or trailing slash |
| `DATABASE_URL` | Provisioned PostgreSQL connection string. The app uses the standard PostgreSQL protocol and honors the connection's TLS settings. |
| `HARBORSTEP_OIDC_ISSUER`, `HARBORSTEP_OIDC_CLIENT_ID`, `HARBORSTEP_OIDC_CLIENT_SECRET` | Dedicated managed OIDC client with discovery, authorization code + S256 PKCE, client-secret POST, and UserInfo exposing a stable `sub` and boolean `email_verified`. Register the exact origin plus `/api/workspace/auth/callback`. |
| `HARBORSTEP_SESSION_SECRET` | Random server-only secret of at least 32 bytes for signed, expiring cookies |
| `NEANDER_STORAGE_BUCKET` | Neander's private Google Cloud Storage bucket. The app uses short-lived credentials from the runtime workload identity and checks access before download. |
| `RESEND_API_KEY`, `HARBORSTEP_MAIL_FROM` | Managed Resend send authorization and a verified Harborstep sender for this environment. Disable link tracking for invitation and task URLs. |
| `HARBORSTEP_SCHEDULER_SECRET` | Random secret of at least 32 characters. Configure the managed HTTPS scheduler to send `POST /api/workspace/jobs/reminders` with this environment's bearer authorization and retries. |

Before changing the storage binding on an environment that already has evidence,
verify that the managed bucket contains its existing `harborstep/` objects with
the same keys. Attachment records do not carry bucket names.

The template initializer applies [the migration](../db/001_harborstep.sql) using the provisioned initializer database role. That role needs schema creation and seed write access. Give the runtime role SELECT on `harborstep_leads` and SELECT/UPDATE on `harborstep_workspace`. The app stores one team per deployment. Register each internal lead by inserting their verified, lowercase test address and display name in `harborstep_leads`. Lead role changes take effect on the next app request. Contacts join by redeeming a seven-day invitation bound to the recipient's managed identity. Use the issuer's account recovery and verification flows for lost access. Operators handle removal of a contact's active membership when required.

Start scheduled checks throughout the day to drain invitations and due or overdue reminders. The app deduplicates reminders by environment database, UTC date, project, task and current owner. Before attempting delivery it skips obsolete assignments and completed work. The endpoint returns a retryable response when send failures or more queued deliveries remain. A reminder retries with its original provider key and payload for up to 23 hours from its first handoff attempt. Until acceptance is confirmed, the affected task cannot be reassigned and no new reminder key is issued for that recipient and task. A handoff still unconfirmed after the retry window requires provider reconciliation before reassignment can resume. A lead can send a fresh invitation if earlier delivery expires. Preview/staging qualification requires actual inbox delivery and correct links, including the identity provider's verification or recovery mail if used.

A confirmed rejection of the first handoff releases the reassignment block. A
rejected retry leaves any earlier unknown outcome in place. Scheduler results
include an `unconfirmed` count when ineligible or out-of-window handoffs need
provider reconciliation. Those rows do not consume the delivery batch.

### Reconciling a reminder

From the exact deployed source, an operator with authorized workspace database
access can run `node scripts/reconcile-reminder.mjs list` with that environment's
`DATABASE_URL` binding. The command lists expired handoffs with recipient,
first-attempt time and original provider key. Keep this output in the
operator session.

Use authoritative provider records or provider support to confirm the terminal
outcome of that specific request. An empty inbox, an expired idempotency key,
or a rejection of a later retry cannot establish nonacceptance. Leave ambiguous
rows fenced. Once confirmed, run one of these commands with a sanitized provider
record or support case ID:

```sh
node scripts/reconcile-reminder.mjs resolve ID accepted EVIDENCE_ID 2026-12-16T12:00:00.000Z
node scripts/reconcile-reminder.mjs resolve ID not-accepted EVIDENCE_ID
```

Use the provider's UTC acceptance timestamp for an accepted request. The
operation records the outcome and releases reassignment without replaying the
old request. A later tick can send the new assignee's reminder normally.

Evidence bytes go to storage by opaque object key. The app checks project membership, task ownership and visibility before serving a download. If an upload succeeds and its database write fails, the resulting orphan remains private and has no downloadable app record. Operators can compare stored object keys with the attachment records before removing orphans. Use the normal DB backup and private bucket retention policies for operational recovery.

## Synthetic first use

On an empty workspace, **Load fictional pilot** creates a reusable plan and onboarding projects for Cedar Tools and Vale Studio. It does not create identities or send mail. Use controlled OIDC accounts and inboxes for tests that send invitations and reminders. Start the staging probe with the template-initialized plan and zero projects.

For template seed verification, run `node .neander/seed.mjs --initialize` with
the isolated initializer database binding. It applies the schema and seeds the reusable pilot plan. It
creates no login, lead, project, invitation or mail. Rerunning the seed preserves
saved edits and deletions.

To exercise the declared seed command against PostgreSQL in a disposable schema,
set `HARBORSTEP_TEST_POSTGRES_URL` to a dedicated loopback database and run
`node --test tests/template-postgres.test.mjs`. The test applies the migration
and checks that seed retries preserve the initial plan and subsequent edits.

Run source checks with `pnpm verify`. Prompted managed checks use `pnpm probe:staging` as described in [PR evidence](pr-evidence.md).
