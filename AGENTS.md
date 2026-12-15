# Development guidance

- Read README.md for the pinned runtime, setup and check commands.
- Use feature branches and PRs. Keep required CI checks and branch protections
  intact. Independent, code-owner and last-push approvals are not required.
- Run `pnpm verify` and relevant production checks for code changes.
- Before Next.js changes, read the installed `node_modules/next/dist/docs/` guide.
- For any UI build, change or review, follow
  `.agents/skills/user-interface-framework/SKILL.md`. Use one of Neander's UI
  frameworks, such as Attio or Linear, when it matches the app's main job.
  Otherwise, use stock shadcn/ui with its official neutral theme as the fallback.
  Record the choice, and report UI work as done only after the skill's checks pass.
  Clone Lab owns this skill: change it there, then copy it here.
- Keep secrets in ignored local environment files, never in source or logs.
- Update `.neander/compose.yaml` with any new runtime requirements; keep migrations
  explicit and use isolated test data when persistence is added.
- Publish approved source through Neander without bypassing protected-main rules.
- Follow the [acceptance and public release procedure](docs/acceptance.md) for
  the repository type.
