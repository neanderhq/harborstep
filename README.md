# Harborstep

Harborstep manages customer onboarding from reusable plans to go-live. Internal leads coordinate deadlines and dependencies. Invited contacts complete assigned work and share private evidence.

See [managed runtime setup](docs/managed-runtime.md) and [PR evidence](docs/pr-evidence.md).

## Development

Use Node **24.22.3** and pnpm **11.18.0** (`mise.toml`).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:3000. Application source is in `app/`; the display name is in
`project.json`. The signed-out page and health route run without service configuration. The managed runtime guide lists the bindings for signed-in journeys. Put real local environment values in ignored `.env.local`.

## Checks

```sh
pnpm verify
pnpm audit --prod --audit-level high
pnpm exec playwright install chromium
docker build -f .neander/Dockerfile -t neander-app-starter:ci .
python3 scripts/test_entrypoint.py
pnpm test:production
```

CI runs `policy`, `app` and `production` on pull requests and main pushes. These
cover types, lint, the health contract, repository policy, production build,
container entrypoint and browser smoke tests. See [coverage](docs/testing.md).
Add tests for application behavior as it is implemented.

The runtime OS comes from the digest-pinned `NEANDER_RUNTIME_BASE` default in
`.neander/Dockerfile`, declared as the `alpine-3-24` profile in
`.neander/runtime-base.json`. Node **24.22.3** is copied from the separately pinned
build stage. Distro security updates and required native libraries are installed
without per-advisory package floors; npm, pnpm and Yarn stay in the build stage.
The runtime keeps UID/GID 1000, the literal environment-bundle entrypoint and the
same app command. Docker Dependabot proposes weekly pin updates for review.

For template onboarding, report `runtime_base_profile: alpine-3-24` with the
repository's Node version and database profile. The private publisher selects
the maintained OS digest from its trusted policy, rebuilds without cached layers,
verifies app behavior and scans the saved image IDs before publication. The
generated pin remains the default for ordinary local builds and user republish.
Run `docker build --no-cache ...` when verifying security maintenance locally.
Existing clones adopt this recipe through their own reviewed changes; starter
maintenance does not release them or change an existing registered image.

## Deployment and contributions

`.neander/compose.yaml` and `.neander/Dockerfile` define normal Neander Publish.
Work in feature branches and submit PRs; `main` requires passing CI and resolved
review conversations. Independent, code-owner and last-push approvals are not
required. Neander's current Publish flow can push to `main`, so verify it works
from a verified main revision without bypassing branch protection.

This repository remains private. Public release is a maintainer action after
acceptance; see [release procedure](docs/acceptance.md).

## Layout

- `app/`: Harborstep UI and HTTP routes.
- `lib/`: onboarding workflow, authorization and managed service adapters.
- `drizzle/`: explicit PostgreSQL migration and journal.
- `.github/`: CI, CODEOWNERS and PR checklist.
- `.neander/`: deployment recipe, Dockerfile and entrypoint.
- `scripts/`, `tests/`: verification and repository setup tools.
- `docs/`: technical setup, verification and source provenance.

Third-party packages retain their licenses. No open-source license is supplied
for this private repository; review licensing before public release. Source
provenance is recorded in [starter-provenance.json](docs/starter-provenance.json).

## Create a private project

From this starter checkout, a maintainer with GitHub access and a configured Git
identity runs:

```sh
python3 scripts/repository.py create \
  --repo neanderhq/your-project \
  --title 'Your Project'
```

The tool creates a private repository, initializes its name/provenance and applies
required CI and branch settings with zero required approvals. CODEOWNERS contains
no owner rules, so new clone PRs do not automatically request anyone's review.
Setup rejects active CODEOWNERS rules. The tool does not invite collaborators.
Verify green CI and the intended account's Neander repository access before handoff. See
[technical kickoff](docs/kickoff.md). The reusable starter itself stays private.

Clone Lab onboarding passes `--clone-lab` to enable the shared required Codex
review and GitHub auto-merge after the initial commit and branch protections are
in place. Run the command with an organization account that can set repository
properties. If enrollment fails after creation, inspect the existing project
and use `protect --repo OWNER/NAME --clone-lab` to finish setup.
