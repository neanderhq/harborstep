# Harborstep PR evidence

Harborstep's acceptance journeys cover workspace setup, onboarding plans, collaboration, private evidence, scheduled reminders and go-live.

## Prior acceptance observations

The starter provenance is recorded in [starter-provenance.json](starter-provenance.json). Record the candidate source SHA and deployment identity when running managed verification.

| Journey or check | Expected observation | Local | Managed preview | Staging Publish |
| --- | --- | --- | --- | --- |
| Fresh managed entry | Lead signs in with verified identity into a migrated workspace containing exactly the fictional reusable plan and no projects | Unverified | Unverified | Unverified |
| Plans, milestones, dependencies and deadlines | Save and launch a reusable plan, reopen persisted work, and find an overdue task | Unverified | Unverified | Unverified |
| `go-live`, lead and Cedar Tools contact | Receive and redeem a private invitation, complete the blocker as the current customer owner, finish dependent work as lead, mark go-live and reopen it | Unverified | Unverified | Unverified |
| `portal-privacy`, Cedar Tools and Vale Studio contacts | Reopen assigned customer work, deny other projects and internal evidence on page and direct API/download links | Unverified | Unverified | Unverified |
| Task comments and evidence | Save and reopen a contact comment and shared file through the managed database and private bucket | Unverified | Unverified | Unverified |
| Same-revision restart | Sign in again after a supported restart and compare the saved comment, file record and download bytes. Check signed-out and cross-contact access. | Unverified | Unverified | Unverified |
| Reminder reassignment | Scheduled job sends to the current owner, and delivered link returns to the correct environment and task | Unverified | Unverified | Unverified |
| Unverified or mismatched identity, expired invitation and reuse | Reject an unverified account, deny a mismatched recipient or subject, and restrict expired or reused links | Unverified | Unverified | Unverified |
| Email inventory and rendering | Review Harborstep invitation and reminder HTML/plain text, sender, link destination and phone rendering. Inspect the native Identity Platform sign-in link, which verifies the address and also serves repeat sign-in. | Unverified | Unverified | Unverified |
| Capacity for teams of up to 200 | Exercise an isolated team of 200 with normal reads, writes and concurrent assignment changes | Unverified | Unverified | Unverified |
| Browser usability and accessibility | Check all states across desktop/tablet/phone sizes, keyboard, axe and independent visual review | Incomplete | Unverified | Unverified |

Local readiness is **incomplete**. Managed preview and staging Publish readiness are **unverified**. Public release is outside this task.

- **Passed locally:** 12 Python repository policy tests and static checks of the service declarations, template cover, migration input paths and lockfile references.
- **Pending CI:** frozen install, application tests including disposable PostgreSQL migration and seed, TypeScript, ESLint, audit, Next.js build and container/browser checks. The local environment lacked Node, pnpm, PostgreSQL server tools and Docker.
- **Pending managed verification:** Exercise the [headless certifier](../.neander/certify.mjs) in disposable staging. The manual probe below covers separate contact accounts, same-revision restart and inbox rendering. Independent visual review and accessibility scans are pending.

## Probe handoff

In each environment, start from the template initializer with a verified first-publisher lead, separate controlled Cedar and Vale inboxes, and the operator-verified deployment SHA. The initializer creates one fictional reusable plan and zero projects. Pause automatic ticks in the disposable deployment before the tasks are assigned and resume them after both transfers. For the optional controlled retry branch, use an authorized provider test control that can reject one submission before acceptance. The protocol fixture covers that branch when the control is unavailable. Collect inbox evidence on one UTC date. With the pinned Node and Chromium installed, set these probe inputs and run `pnpm probe:staging`.

| Input | Value |
| --- | --- |
| `HARBORSTEP_PROBE_ENVIRONMENT` | `managed-preview` or `staging-publish` |
| `HARBORSTEP_PROBE_SOURCE` | Operator-confirmed 40-character deployed app SHA |
| `HARBORSTEP_PROBE_SOURCE_EVIDENCE` | Sanitized deployment record ID tying the origin to that SHA, using letters, digits, dots, underscores or hyphens |
| `HARBORSTEP_PROBE_DEPLOYMENT_RECORD` | Local JSON record for the deployment identity, reviewed against the control plane before the run |
| `HARBORSTEP_PROBE_ORIGIN` | Environment HTTPS origin |
| `HARBORSTEP_PROBE_CEDAR_EMAIL`, `HARBORSTEP_PROBE_VALE_EMAIL` | Controlled contact addresses |
| `HARBORSTEP_PROBE_CONTROLLED_RETRY` | Set to `1` only when the disposable deployment has an authorized provider rejection control |

The probe opens separate browser sessions. Operators complete ordinary managed sign-in, open real delivered invitation and reminder links in the correct probe browser, and trigger or observe the managed schedule. Before the run, record the `id`, `deploymentId`, `origin`, `environment`, `source` and `imageDigest` from the reviewed deployment evidence. Use a full SHA-256 image digest prefixed with `sha256:`.

During the restart phase, use the deployment's supported runtime restart with the same revision, image and service bindings. Prepare a local JSON record from the resulting control-plane operation with `id`, `operation` (`restart`), `status` (`succeeded`), UTC ISO timestamps `startedAt` and `finishedAt` with milliseconds, and `before` and `after` objects with the same deployment identity fields. The run checks that the operation falls between the saved-data checkpoint and the fresh sign-in. Missing or inconsistent evidence leaves the restart unverified. A fresh signed-out browser still checks the entry screen and download denial. Fresh contact sessions check the saved comment, file metadata, exact private bytes and other-contact denial.

The collaboration probe leaves the dependent task open in the foreground while the new owner completes its prerequisite. It checks readiness in the same document and checks that the transferred task's lead-only note remains visible only to the lead.

The probe checks the seeded baseline before creating run-prefixed records. It writes the run ID, declared source, origin, results and evidence IDs as JSON. Retain safe evidence with the PR. Invitation URLs, browser storage state, inbox data and credentials stay with operators. Record each skipped or interrupted journey as unverified and include a safe explanation and the next check. The probe's mail observations combine operator-confirmed inbox delivery with executable link and behavior checks.

### Email checklist for each environment

The sender inventory was reviewed against Harborstep source
`e4637039514e8005589c0ce1033b36c7e1cca678` on 2026-12-16. In
`lib/services.ts`, `mailMessage` renders the first invitation, numbered
replacement and reminder, and `deliver` submits both formats to managed SES.
In `lib/identity.ts`, `sendSignInLink` requests Identity Platform's managed
`EMAIL_SIGNIN` message.
Verification, recovery and any additional tenant templates require a review
of the deployed provider configuration. Record the deployment revision again
when collecting inbox captures and provider-template evidence.

| Actual sender | Message kinds | Evidence to collect |
| --- | --- | --- |
| Harborstep through managed SES | First invitation and numbered replacement | Controlled inbox capture or sanitized send payload. Verify project and recipient context, the latest link and expiry recovery. |
| Harborstep through managed SES | Due-task reminder | Controlled inbox capture or sanitized send payload. Verify the current recipient and correct task destination. |
| Managed Identity Platform | Sign-in, verification or recovery where configured | Confirm the provider's configured message inventory, including any additional kinds. Retain equivalent provider-template evidence or an inbox capture for each kind. Record provider evidence for any kind that does not send email. |

For each applicable message, compare the subject and recipient context and verify
that HTML and plain text use equivalent absolute action URLs for that environment.
Review actual email-client rendering at 375 and 640 pixels with images disabled.
Use long, Unicode and HTML-like fictional content where the sender accepts user
content. Record the client, width, wrapping, link label, focus and touch target.
Keep private links and inbox contents out of the PR. Each local review record
has `id`, `kind` (the probe check name), `sourceEvidence`, `deployment` (the
same identity fields as above) and `type` (`inbox-capture`,
`provider-template` or `provider-configuration`). For the identity inventory,
include the full `inventory` string, for example
`sign-in:mail,verification:none,recovery:none`. A record for an individual
identity kind includes its `disposition` (`mail` or `none`).

For mail, add `sender`, `subject`, and the hexadecimal SHA-256 digests of the
normalized absolute URLs as `htmlActionDigest` and `textActionDigest`.
Review the actual MIME alternatives or provider templates and add a `bodies`
object with entries for `text/html` and `text/plain`. In each entry set
`present: true` only after confirming that format exists and record the
visible `brand` as `Harborstep`. For application mail, also record the
visible `project` name in each entry. Read those values from the body,
independently of the subject and envelope. Keep the captures themselves local.
Application captures also include `project`, `recipient` and `actionOrigin`.
For identity mail, record `recipientContextVerified` and
`deploymentActionVerified` after review. The `clients` object has a record for
each width keyed by `375` and `640`, with `id`, email client `name`, numeric
`width`, and booleans `imagesDisabled`, `wraps`, `focus` and `touchTarget`.
The probe records matching reviews as operator evidence.

The probe requires evidence for the managed delivery and a repeated tick.
The controlled retry branch also checks the initial rejection and progress for
the unaffected reminder. Both branches check that the already-open Overdue view
shows both new owners, count both tasks against both inboxes for each tick, and
open both actual reminder links.
The Cedar probe signs in from the first invitation while it is current, issues
update 1 and checks rejection of the superseded link. It then opens the
delivered replacement in a separate browser with the established Vale session
and checks 403 and account switching. The intended contact redeems the
replacement from the original Cedar session.

For the separate Vale expiry check, sign in while the first invitation is current,
retain the delivered invitation and
verify that its stored deadline has passed before issuing any replacement. In a
disposable environment, the operator may move only this unredeemed invitation's
stored deadline into the past. Prepare local JSON evidence with `id`,
`sourceEvidence`, `project` (project ID), `recipient`, `inviteDigest` (the
stored token digest), `current: true`, `redeemed: false`, and UTC ISO
timestamps `expiresAt` and `capturedAt` with milliseconds. Capture that
state immediately before testing the expired link.
The intended signed-in contact must get a 410 and recovery instructions.
Open the expired link separately in a fresh signed-out browser and submit
the intended address. The generic confirmation must tell the contact how to
request a replacement. Use that fresh browser to sign in from the delivered
update 1 and redeem it.
