# Harborstep managed runtime

Harborstep is an operator-managed onboarding workspace. An internal lead signs in, creates a plan, and launches a project. A customer contact receives an invitation and signs in with that verified address. The contact sees only projects they joined and tasks currently assigned to them. Internal attachments and internal-task comments stay private. Go-live requires every task to be complete. Deadlines and reminder dates use UTC.

## Bindings

Use the starter's normal Neander preview and Publish recipe. Configure separate resources and environment bundles for preview and staging, including separate database branches, storage buckets, session and scheduler secrets, and the public HTTPS origin used in email and OIDC callbacks. The runtime does not provision resources or run schema changes at startup.

| Binding | Contract |
| --- | --- |
| `HARBORSTEP_ORIGIN` | Public HTTPS origin without a path or trailing slash |
| `DATABASE_URL` | Managed Neon PostgreSQL connection string used with the Neon HTTPS SQL endpoint |
| `HARBORSTEP_OIDC_ISSUER`, `HARBORSTEP_OIDC_CLIENT_ID`, `HARBORSTEP_OIDC_CLIENT_SECRET` | Dedicated managed OIDC client with discovery, authorization code + S256 PKCE, client-secret POST, and UserInfo exposing a stable `sub` and boolean `email_verified`. Register the exact origin plus `/api/workspace/auth/callback`. |
| `HARBORSTEP_SESSION_SECRET` | Random server-only secret of at least 32 bytes for signed, expiring cookies |
| `HARBORSTEP_EVIDENCE_BUCKET` | Private Google Cloud Storage bucket with public access prevention and uniform access. Give the runtime workload identity object create/read access. The app uses short-lived credentials from the runtime metadata service. |
| `RESEND_API_KEY`, `HARBORSTEP_MAIL_FROM` | Managed Resend send authorization and a verified Harborstep sender for this environment. Disable link tracking for invitation and task URLs. |
| `HARBORSTEP_SCHEDULER_SECRET` | Random secret of at least 32 characters. Configure the managed HTTPS scheduler to send `POST /api/workspace/jobs/reminders` with this environment's bearer authorization and retries. |

Apply [the migration](../db/001_harborstep.sql) using the operator's database migration role. Give the runtime role SELECT on `harborstep_leads` and SELECT/UPDATE on `harborstep_workspace`. The app stores one team per deployment. Register each internal lead by inserting their verified, lowercase test address and display name in `harborstep_leads`. Lead role changes take effect on the next app request. Contacts join by redeeming a seven-day invitation bound to the recipient's managed identity. Use the issuer's account recovery and verification flows for lost access. Operators handle removal of a contact's active membership when required.

Start scheduled checks throughout the day to drain invitations and due or overdue reminders. The app deduplicates reminders by environment database, UTC date, project, task and current owner. Before attempting delivery it skips obsolete assignments and completed work. The endpoint returns a retryable response when send failures or more queued deliveries remain. A reminder retries with its original provider key and payload for up to 23 hours from its first handoff attempt. Until acceptance is confirmed, the affected task cannot be reassigned and no new reminder key is issued for that recipient and task. A handoff still unconfirmed after the retry window requires provider reconciliation before reassignment can resume. A lead can send a fresh invitation if earlier delivery expires. Preview/staging qualification requires actual inbox delivery and correct links, including the identity provider's verification or recovery mail if used.

A confirmed rejection of the first handoff releases the reassignment block. A
rejected retry leaves any earlier unknown outcome in place. Scheduler results
include an `unconfirmed` count when ineligible or out-of-window handoffs need
provider reconciliation. Those rows do not consume the delivery batch.

Evidence bytes go to storage by opaque object key. The app checks project membership, task ownership and visibility before serving a download. If an upload succeeds and its database write fails, the resulting orphan remains private and has no downloadable app record. Operators can compare stored object keys with the attachment records before removing orphans. Use the normal DB backup and private bucket retention policies for operational recovery.

## Synthetic first use

On an empty workspace, **Load fictional pilot** creates a reusable plan and onboarding projects for Cedar Tools and Vale Studio. It does not create identities or send mail. Use controlled OIDC accounts and inboxes for tests that send invitations and reminders. Use an empty database without loading the pilot for the staging probe.

Run source checks with `pnpm verify`. Prompted managed checks use `pnpm probe:staging` as described in [PR evidence](pr-evidence.md).
