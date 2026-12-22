# Neander Customer Onboarding

Neander Customer Onboarding manages customer onboarding from reusable plans to go-live. Internal leads coordinate deadlines and dependencies. Invited contacts complete assigned work and share private evidence.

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

See the [release procedure](docs/acceptance.md) for source publication.

## Layout

- `app/`: Neander Customer Onboarding UI and HTTP routes.
- `lib/`: onboarding workflow, authorization and managed service adapters.
- `drizzle/`: explicit PostgreSQL migration and journal.
- `.github/`: CI, CODEOWNERS and PR checklist.
- `.neander/`: deployment recipe, Dockerfile and entrypoint.
- `scripts/`, `tests/`: verification and repository setup tools.
- `docs/`: technical setup, verification and source provenance.

## License

Neander Customer Onboarding is available under the [MIT License](LICENSE). Third-party packages
retain their own licenses. See the [source release notes](docs/source-release.md)
and [starter provenance](docs/starter-provenance.json).
