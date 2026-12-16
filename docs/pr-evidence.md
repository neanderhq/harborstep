# Harborstep PR evidence

Reviewed scope is Harborstep issue #90. The app identity and scenario names come from the supplied brief. OnRamp is the behavioral benchmark. The supplied evidence register has zero findings, and the open reference question `reference-flow` still covers `go-live` and `portal-privacy`. A dated public demo or public docs can clarify the benchmark behavior. Reference coverage does not grade the implementation.

## Prior acceptance observations

The starter provenance is recorded in [starter-provenance.json](starter-provenance.json). A committed app SHA and managed deployment source mapping are pending operator verification. The runtime and test source fingerprint is `3a5731dea52eae155e6040de5114badf2fc2c9afc7d44786c6d7ca75da9fdd7c` (SHA-256 of the sorted content-hash manifest for app, library, migration, runtime configuration, scripts and tests).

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
| Email inventory and rendering | Review Harborstep invitation and reminder HTML/plain text, sender, link destination and phone rendering. Identify and exercise applicable OIDC verification or recovery emails. | Unverified | Unverified | Unverified |
| Capacity for teams of up to 200 | Exercise an isolated team of 200 with normal reads, writes and concurrent assignment changes | Unverified | Unverified | Unverified |
| Browser usability and accessibility | Check all states across desktop/tablet/phone sizes, keyboard, axe and independent visual review | Incomplete | Unverified | Unverified |

Local readiness is **incomplete**. Managed preview and staging Publish readiness are **unverified**. Public release is outside this task.

- **Passed:** the 12 existing Python policy tests. The workspace omits a system temporary directory, so the run used a temporary directory under ignored `node_modules`, which the starter's generated-project test excludes when copying the tree.
- **Isolated logic check:** all seven workflow acceptance cases passed in a V8 harness after stripping type annotations and substituting deterministic crypto functions. Both browser scripts parsed. The pinned Node runner and browser execution are still unverified.
- **Unverified:** Node acceptance tests in [harborstep.test.mjs](../tests/harborstep.test.mjs), TypeScript, ESLint, Next.js production build and the container/browser smoke. This workspace has no runnable pinned Node, pnpm or Docker. The package registry is unreachable. Run normal CI on the app PR and record its exact source. The independent visual review and axe scans are pending. The UI foundation gap and native-control path are recorded in [the stack decision](architecture/stack-decision.md).
- **Unverified:** the integrated Neon HTTPS, OIDC callback, Resend delivery, Cloud Scheduler and workload-identity operations. No managed environments or controlled inboxes were available for verification. Validate the bindings and run the probe independently against fresh managed preview and staging Publish.

## Probe handoff

In each environment, start from the template initializer with a registered controlled lead, separate controlled Cedar and Vale inboxes, and the operator-verified deployment SHA. The initializer creates one fictional reusable plan and zero projects. Isolate automatic scheduler ticks before beginning the probe and run the three controlled invocations on the same UTC day. The retry journey requires a staging provider control that can temporarily reject one reminder before acceptance while leaving other sends intact. With the pinned Node and Chromium installed, set these probe inputs and run `pnpm probe:staging`.

| Input | Value |
| --- | --- |
| `HARBORSTEP_PROBE_ENVIRONMENT` | `managed-preview` or `staging-publish` |
| `HARBORSTEP_PROBE_SOURCE` | Operator-confirmed 40-character deployed app SHA |
| `HARBORSTEP_PROBE_SOURCE_EVIDENCE` | Sanitized deployment record ID tying the origin to that SHA, using letters, digits, dots, underscores or hyphens |
| `HARBORSTEP_PROBE_DEPLOYMENT_RECORD` | Local JSON record for the deployment identity, reviewed against the control plane before the run |
| `HARBORSTEP_PROBE_ORIGIN` | Environment HTTPS origin |
| `HARBORSTEP_PROBE_CEDAR_EMAIL`, `HARBORSTEP_PROBE_VALE_EMAIL` | Controlled contact addresses |

The probe opens separate browser sessions. Operators complete ordinary managed sign-in, open real delivered invitation and reminder links in the correct probe browser, and trigger or observe the managed schedule. Before the run, record the `id`, `deploymentId`, `origin`, `environment`, `source` and `imageDigest` from the reviewed deployment evidence. Use a full SHA-256 image digest prefixed with `sha256:`.

During the restart phase, use the deployment's supported runtime restart with the same revision, image and service bindings. Prepare a local JSON record from the resulting control-plane operation with `id`, `operation` (`restart`), `status` (`succeeded`), UTC ISO timestamps `startedAt` and `finishedAt` with milliseconds, and `before` and `after` objects with the same deployment identity fields. The run checks that the operation falls between the saved-data checkpoint and the fresh sign-in. Missing or inconsistent evidence leaves the restart unverified. A fresh signed-out browser still checks the entry screen and download denial. Fresh contact sessions check the saved comment, file metadata, exact private bytes and other-contact denial.

The collaboration probe leaves the dependent task open in the foreground while the new owner completes its prerequisite. It checks readiness in the same document and checks that the transferred task's lead-only note remains visible only to the lead.

The probe checks the seeded baseline before creating run-prefixed records. It writes the run ID, declared source, origin, results and evidence IDs as JSON. Retain safe evidence with the PR. Invitation URLs, browser storage state, inbox data and credentials stay with operators. Record each skipped or interrupted journey as unverified and include a safe explanation and the next check. The probe's mail observations combine operator-confirmed inbox delivery with executable link and behavior checks.

### Email checklist for each environment

| Actual sender | Message kinds | Evidence to collect |
| --- | --- | --- |
| Harborstep through Resend | First invitation and numbered replacement | Controlled inbox capture or sanitized send payload. Verify project and recipient context, the latest link and expiry recovery. |
| Harborstep through Resend | Due-task reminder | Controlled inbox capture or sanitized send payload. Verify the current recipient and correct task destination. |
| Managed OIDC identity provider | Sign-in, verification or recovery where configured | Confirm the provider's configured message inventory, including any additional kinds. Retain equivalent provider-template evidence or an inbox capture for each kind. Record provider evidence for any kind that does not send email. |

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
`sign-in:none,verification:mail,recovery:mail`. A record for an individual
identity kind includes its `disposition` (`mail` or `none`).

For mail, add `sender`, `subject`, and the hexadecimal SHA-256 digests of the
normalized absolute URLs as `htmlActionDigest` and `textActionDigest`.
Application captures also include `project`, `recipient` and `actionOrigin`.
For identity mail, record `recipientContextVerified` and
`deploymentActionVerified` after review. The `clients` object has a record for
each width keyed by `375` and `640`, with `id`, email client `name`, numeric
`width`, and booleans `imagesDisabled`, `wraps`, `focus` and `touchTarget`.
The probe records matching reviews as operator evidence.

The probe also requires
evidence for the first managed tick, retry and repeated tick. It checks that the
already-open Overdue view shows both new owners, counts both tasks against both
inboxes for each tick, and opens both actual reminder links.
The Cedar probe waits for delivery of the first invitation, issues update 1 and
checks rejection of the superseded link. It then opens the delivered replacement
as the Vale contact in a separate browser and checks 403 and account switching.
The intended contact redeems the replacement from the original Cedar session.

For the separate Vale expiry check, retain the first delivered invitation and
verify that its stored deadline has passed before issuing any replacement. In a
disposable environment, the operator may move only this unredeemed invitation's
stored deadline into the past. Prepare local JSON evidence with `id`,
`sourceEvidence`, `project` (project ID), `recipient`, `inviteDigest` (the
stored token digest), `current: true`, `redeemed: false`, and UTC ISO
timestamps `expiresAt` and `capturedAt` with milliseconds. Capture that
state immediately before testing the expired link.
The intended signed-in contact must get a 410 and recovery instructions, then
be able to accept the delivered update 1 in the same session.
