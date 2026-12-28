# Harborstep managed runtime

Harborstep runs one onboarding workspace per Neander deployment. The first publisher uses the verified address on their Neander account. Harborstep looks up that address through Neander's mounted publisher adapter and claims the lead role against the verified tenant UID in PostgreSQL. Shared Preview uses the mounted Preview owner helper. Invited contacts use the same sign-in flow, then redeem their recipient-bound project invitation. A sign-in link proves email ownership. An invitation grants project access. Neither link grants a lead role.

## Runtime bindings

[Compose](../.neander/compose.yaml) requests PostgreSQL, Identity Platform, private storage, SES, and EventBridge Scheduler. Neander supplies these bindings alongside the application's HTTPS origin and generated session secret.

| Binding | Use |
| --- | --- |
| `DATABASE_URL` | Neon PostgreSQL connection string with provider TLS configuration |
| `HARBORSTEP_ORIGIN`, `HARBORSTEP_SESSION_SECRET` | Environment-specific links, signed app sessions and scoped scheduler authorization |
| `NEANDER_AUTH_PROJECT_ID`, `NEANDER_AUTH_TENANT_ID`, `NEANDER_AUTH_API_KEY` | Native tenant email-link exchange and verified account lookup |
| `NEANDER_AUTH_FIRST_PUBLISHER_URL`, `NEANDER_AUTH_CREDENTIAL_MODE`, `NEANDER_PUBLISHED_RUNTIME_URL` | Verified first publisher lookup through the shared runtime in `app-pass` mode |
| `TRUSTED_CLIENT_IP_HEADER` | Optional Neander ingress binding for per-requester sign-in limits |
| `NEANDER_STORAGE_BUCKET` | Private evidence storage through the Google Cloud Storage SDK and platform-provided Application Default Credentials |
| `NEANDER_EMAIL_FROM`, `AWS_SES_CONFIGURATION_SET` | Managed sender and SES delivery configuration |
| `AWS_REGION`, runtime AWS credentials, `AWS_SCHEDULER_GROUP`, `AWS_SCHEDULER_EXECUTION_ROLE_ARN`, `HARBORSTEP_REMINDER_FUNCTION_ARN` | Signed SES and Scheduler requests, Scheduler group and permission to invoke the declared function |

Neander runs the explicit migration profile before rollout. The runner takes a database advisory lock and applies [the migration](../drizzle/0000_harborstep.sql) through Drizzle. The template seed reuses that runner and adds one fictional plan on first use. It creates no project, account, invitation, or mail. For a deployment with existing Harborstep data, the first verified sign-in in the managed tenant binds the previous lead or contact membership to the new UID for that address. Check that the current storage bucket retains the existing evidence keys before switching database or bucket bindings.

Evidence uploads reserve a task slot in PostgreSQL before creating a private object. A retry with the same upload key can finish the reservation before it expires. Downloads recheck project membership, task ownership and file visibility before fetching completed evidence. The managed reminder job reclaims expired reservations and sweeps the workspace's evidence namespace using generation-matched deletes. Previously completed evidence retains its original object keys. Use normal database backups and bucket retention for recovery.

Workspace sessions expire after eight hours and have individual records in PostgreSQL. Signing out deletes the current session record. Sessions issued before the session migration require a fresh sign-in.

Sign-in requests have per-instance, one-minute budgets before workspace or identity work. When the trusted ingress address is unavailable, sign-in uses a shared fallback budget for that route. Link requests also have a separate budget per normalized email address.

## Scheduled reminders and mail

Opening the authenticated lead workspace or setting up a project registers the environment's recurring managed schedule. Workspace loads retry failed registration while it is missing, after responding to the browser. Email-link redemption returns the session and original destination independently. Scheduler invokes the declared Lambda, which forwards an origin-scoped authorization value to the Harborstep job. The job uses current UTC deadlines, completion, project state and assignee authorization to enqueue reminders. Reassigning, completing or deferring a task invalidates an unsent reminder. A short claim prevents another worker from sending the same item and prevents reassignment while a reminder handoff is in progress.

Invitations and reminders share the existing HTML and plain-text renderer. The app stores the payload before handing it to SES and records the real SES message ID when SES accepts it. Confirmed rejections can retry with the same body. A timeout or an interrupted acceptance write leaves an unconfirmed attempt and fences further submissions for that reminder. SES acceptance and inbox delivery are separate observations. Unconfirmed reminders do not consume the delivery batch. Leads can issue a replacement invitation, which invalidates the previous link. Unattempted legacy reminders and reminders with a confirmed rejection can retry through SES using the current renderer. Unconfirmed legacy attempts retain their original provider reference and remain fenced.

The scheduler reports when a reminder needs reconciliation, and the lead-only `/api/workspace/jobs/status` lists the affected tasks and provider references. Use authorized workspace database access to run `node scripts/reconcile-reminder.mjs list`. Once the handoff has ended, use the `harborstep-delivery` tag for SES sends or the recorded historical reference to confirm acceptance or nonacceptance through authoritative provider records or support. Record a safe evidence reference and, for acceptance, the UTC acceptance timestamp. A timeout or missing delivery in an inbox is insufficient evidence to release the fence.

```sh
node scripts/reconcile-reminder.mjs resolve ID accepted EVIDENCE_ID 2026-12-16T12:00:00.000Z
node scripts/reconcile-reminder.mjs resolve ID not-accepted EVIDENCE_ID
```

## Verification

Use Node 24 and `pnpm verify` for source checks. The test suite exercises SES command payloads against a fixture, along with recipient authorization, concurrent handoff, retry and cancellation. The migration and seed test starts a temporary PostgreSQL cluster using the runner's installed server tools and stops it on completion. For local use, run `node --test tests/template-postgres.test.mjs` with PostgreSQL server tools installed, set `PGBIN` to their directory, or supply a disposable loopback database in `HARBORSTEP_TEST_POSTGRES_URL`.

The isolated staging harness runs [the headless certifier](../.neander/certify.mjs) with its HTTPS origin and dedicated first-publisher mailbox. The certifier waits for actual tenant, invitation and scheduled reminder emails. It reopens saved plan and go-live data after a fresh sign-in and verifies private evidence bytes and anonymous denial. The [manual journey](pr-evidence.md) covers separate customer sessions, accessibility, inbox rendering, and a same-revision restart.
