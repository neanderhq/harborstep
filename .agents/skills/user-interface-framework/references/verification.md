# Interface verification

These rules stop known broken or unreviewed UI from being reported as finished.
They cannot prove that a UI is perfect.

## Contents

- [Plan the checks](#plan-the-checks)
- [Source review](#source-review)
- [Layout and polish](#layout-and-polish)
- [Accessibility and interaction](#accessibility-and-interaction)
- [Automated tests](#automated-tests)
- [Screenshot comparisons](#screenshot-comparisons)
- [Independent visual review](#independent-visual-review)
- [Finish rule](#finish-rule)
- [Report](#report)

## Plan the checks

Use the real built app with fictional, isolated data. Read scripts before running
them, since some start containers or write data. Before testing, list the changed
screens, the main task from start to finish, each user role, the applicable states
and the supported themes. If a shared component changes, include its affected
callers. If the global theme or app shell changes, include every key screen.

| View | Size in CSS pixels | Required use |
| --- | --- | --- |
| Desktop | 1440 x 900 | Every listed screen and main task |
| Tablet | 820 x 900 | Every listed screen |
| Phone | 375 x 812 | Every listed screen and main task |
| Short desktop | 1280 x 600 | Every listed screen, with its dialogs, menus and sticky actions |
| Short phone | 375 x 600 | Every listed screen, with its dialogs, menus and sticky actions |

Also use the selected framework's required sizes and checks for the screens in
scope. Check every theme people can use. Cover each applicable state at desktop
and phone sizes:

- Populated, empty and no results
- Loading, saving, success, error and retry
- Validation, disabled, read-only and no permission
- Long names and text, missing images, large numbers, and few or many items
- Open menus, dialogs and drawers, including scrolled content

Check other sizes when a state changes the layout. Capture every listed screen at
each required size and theme, and key states at desktop and phone sizes. Record
the route, role, state, size, theme and result. Explain anything marked not
applicable. "Not enough time" is not a valid reason.

## Source review

Check the recorded path, foundation, framework version, dependencies and shared
styles. Trace them from the app's entry point. Files or metadata alone do not prove
that the app uses them.

- **Framework:** compare the app with the selected release's guide, manifest,
  components, tokens and review checks. Its built-in colors and sizes are valid.
  Confirm framework-owned files match the selected release.
- **shadcn fallback:** compare `components.json` and imports with the full
  framework. Then check the stock theme in the running app, in light and dark
  mode. Read each token's computed value on the document root and compare it with
  the full framework's tables. Check that `body` uses the system font stack at
  16px and that each heading has its role's size, weight and letter spacing. Any
  difference fails, unless it is an approved exception. Common failures from
  the foundation default: a blue `primary` or `ring`, blue links, input borders
  of `#71717a` instead of the light `input` gray, Inter and 14px body text.
  Also look at the screenshots: any blue or colored button, link, focus ring,
  progress bar or selected state other than `destructive` fails.
- **Existing or custom design:** compare with the recorded or established design.
  Do not report fallback differences as defects. If the app is not on the shadcn
  foundation, list its main differences from stock shadcn as a migration
  recommendation, not as failures.

From the app's Git root, use these searches to find lines to review. They skip
files the app does not own: Neander's foundation and framework copies, the app's
copy of a framework, and the shared shadcn components. Add any other vendored path
the app records, such as `src/neander-design-pack`:

```sh
X=(':!.neander' ':!src/neander-design-pack' ':!components/ui' ':!src/components/ui')
git grep --untracked -nE '#[0-9a-fA-F]{3,8}([^0-9a-zA-Z]|$)|(rgb|hsl|oklch)a?\(' -- '*.tsx' '*.ts' '*.jsx' '*.js' '*.css' "${X[@]}"
git grep --untracked -nE '(bg|text|border|ring|fill|stroke|from|via|to)-(red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-[0-9]+' -- '*.tsx' '*.ts' '*.jsx' '*.js' '*.css' "${X[@]}"
git grep --untracked -nE 'react-icons|@heroicons|@phosphor|@tabler/icons|@mui|@mantine|antd|next/font|fontsource|fonts\.googleapis' -- package.json '**/package.json' '*.tsx' '*.ts' '*.jsx' '*.js' '*.css' '*.html' "${X[@]}"
git grep --untracked -nE "<(button|input|select|textarea|dialog)([^a-zA-Z0-9-]|$)|createElement\\(['\"](button|input|select|textarea|dialog)['\"]" -- '*.tsx' '*.jsx' '*.ts' '*.js' '*.html' "${X[@]}"
git grep --untracked -nE '!important|style=\{\{|font-family' -- '*.tsx' '*.jsx' '*.css' "${X[@]}"
```

Run them in `bash`, or quote the array as your shell requires. The control search
also covers plain JavaScript and HTML, because some apps build controls in
template strings or with `createElement`. On the fallback path, raw values are
expected only in the theme token block of the global stylesheet. The foundation's `@fontsource` dependency is expected. A font import
or `font-family` in app code is not.

Exit code 1 with no output means no matches. Any other error is not a clean result.
Matches are leads, not automatic failures. Theme tokens, official components,
framework-owned files, brand assets, user content, data colors and suitable native
controls can be valid. Explain remaining matches that do not follow the chosen
path. Do not turn these searches into blanket CI bans.

## Layout and polish

Inspect screenshots and measure the rendered elements with their bounding boxes
and computed styles. Class names alone are not proof. Allow up to 1 CSS pixel for
rounding.

- **Page fit:** the page does not scroll sideways. A wide table, board or canvas
  can scroll inside its own labeled region, where every item remains reachable.
- **Clipping and overlap:** content, actions, focus rings and overlays are not cut
  off or covering something by accident. Intentional truncation has an accessible
  way to read the full value. Sticky items do not hide content or focused controls.
  Content that scrolls under a sticky header or footer inside its own scroll
  region is not an overlap. Confirm that scrolling brings every item fully into
  view and that a focused item is not hidden.
- **Alignment:** items meant to share an edge, center or text baseline differ by
  no more than 1px. Controls meant to match in height also stay within 1px.
- **Spacing:** padding and gaps match the chosen path's tokens, components or
  documented layout. Equivalent items use the same spacing. Explain intentional
  differences in size or optical alignment.
- **Structure:** there is no accidental double padding, duplicate header, empty
  gap, nested card, orphaned item or unstable layout shift.
- **Content:** long or missing content, wrapping, large numbers and different item
  counts do not break the layout.
- **Consistency:** type, icons, colors, radii, borders, shadows and component states
  match the chosen path across equivalent screens.
- **Media:** images keep their proportions and reserved space. Fonts and required
  assets load without broken or fallback rendering.

Any unintended difference is a failure, even if it looks minor. Do not change an
expected value or add an exception only to make a check pass.

## Accessibility and interaction

- Complete the main task with a keyboard. Check Tab order, Enter, Space, arrows,
  Escape, visible focus and focus return. Closing a nested menu must not close its
  parent.
- Check names, labels, headings, errors, status announcements and reduced motion.
  Automated rules do not replace keyboard and semantic checks. Do not claim
  screen-reader behavior without testing a screen reader.
- Check text and focus contrast against the rendered background. Text needs
  4.5:1, or 3:1 when it is at least 24px, or at least 18.66px and bold. Focus
  indicators, meaningful icons and other essential control details need 3:1.
- Stock shadcn has known contrast gaps in light mode: the input border, the
  `ring` focus color and `chart-1` are below 3:1 on white. Report them as known
  stock limitations. They do not fail this check by themselves when each input
  has a visible label, focus is visible and charts do not rely on color alone. Do
  not change the stock tokens to fix them. They are not evidence of WCAG
  compliance, and they do not excuse any other contrast failure.
- On phones, confirm that each control can be activated throughout a 44 by 44px
  area without activating another control. Include any expanded hit area. Links
  within text are exempt. A smaller visible control is fine.
- Check that actions work, prevent duplicate submissions, keep input after an
  error and show the correct result. Reload or reopen the app where data persists.
- Check permissions on the server as well as in the interface.
- Investigate browser errors and failed requests. Any error the app does not
  intentionally handle fails.

## Automated tests

Run the app's required checks and build. Use its existing test tools for focused
regressions. For the affected UI, include:

1. **Playwright:** main tasks, important states, page fit, overlays, and measured
   alignment or spacing where a regression is likely.
2. **axe:** every listed screen and open overlay, in each supported theme, at
   desktop and phone sizes. Scan each important state that changes the content or
   controls. Run WCAG 2 A and AA rules. An in-scope violation fails.
   Review incomplete axe results by hand. Do not disable a rule or exclude content
   only to get a pass. The known stock limitations above do not excuse other findings.

If either tool is missing, add it only when the task covers test dependencies, and
use the app's package manager. Otherwise, ask before changing the app. If the
check cannot run, mark it not run. Do not edit the app during a review-only task.

- Update selectors when semantics change, but keep the same coverage. Query Tabs
  as tabs. A Popover may expose a dialog. Read-first content is text or an edit
  button until editing starts.
- After navigation or hydration, wait for usable content and focus the target
  before keyboard input. Wait for visible conditions instead of fixed delays.
- Find the cause of a failure before changing its test. Do not hide failures with
  retries, skipped tests or weaker assertions.
- A streamed page may send HTTP 200 before rendering not found. Check for the
  unavailable view, no protected content or controls, `noindex` where needed, and
  API 404 responses for unauthorized access.
- Report framework preview or component tests separately from tests of the real
  app, physical devices and hosted behavior. Preview tests cannot replace app tests.

## Screenshot comparisons

For a new app or screen, there is no trusted baseline. Use its first screenshots
for the independent visual review. Save them as a baseline only after that review
passes. Do not create a passing baseline from the same unreviewed output.

For later changes, compare matching routes, roles, states, sizes and themes with
the approved screenshots. Use the app's existing Playwright comparison tools.
Keep the browser, fonts, data, time and animation state consistent.

- Wait for fonts, images and data before capturing. Mask only truly variable
  content that is checked another way. Never mask the area being reviewed.
- Inspect every difference. Fix unintended changes. Update a baseline only after
  an independent reviewer passes an intentional change.
- Use a small, documented tolerance for rendering noise. Never raise it to hide a
  difference. Passing comparisons do not replace layout or accessibility checks.
- If an existing app has no approved baseline, capture it before the change. This
  shows the previous UI, but does not prove it was correct. Independently review
  both the old and new screenshots.

Keep approved fictional baselines with the app's tests. Keep raw or private
captures out of Git. If a required comparison cannot run, mark it not run.

## Independent visual review

Someone or something other than the implementer must inspect the running app. Use
a person, a separate read-only agent or review session that the current task
allows, or Neander's `ui-quality-review`. The implementer's own review and test
output do not count. If no independent reviewer can inspect screenshots, mark this
check not run.

Give the reviewer the app URL or launch steps, exact source version, main task,
roles, chosen path, framework checks, coverage plan, evidence and approved
exceptions. They must use the app and inspect current screenshots for every
required view and state.

For the shadcn fallback, tell the reviewer that the stock neutral theme, the
system font and default shadcn styling are the supplied design system. They are not defects by themselves.
For a matching framework, its documented visual choices are not defects by
themselves. Unclear hierarchy, poor composition, inconsistency and broken UI are
still defects.

| Severity | Meaning |
| --- | --- |
| **High** | Blocks the main task, exposes protected content, makes a required screen unusable or creates a serious accessibility problem |
| **Medium** | Makes the UI visibly broken, confusing, inconsistent or hard to use |
| **Low** | A small polish issue that does not affect the task |

Each finding needs the route, state, size, theme, evidence and effect. Alignment,
padding, clipping and overlap defects fail at any severity. A reviewer verdict of
`pass` is not enough if required evidence is missing. A `revise` or `fail` verdict
fails this check until the problems are fixed and independently rechecked.

## Finish rule

Follow this order: **build -> test -> independent visual review -> fix -> retest
and review again**.

Repeat every affected check after a fix. Include all callers of a changed shared
component. Retest every key screen after a global style, theme, font or layout
change. If the impact is unclear, retest the full plan.

Evidence must match the exact app source, dependencies, configuration and build
being reported. For uncommitted work, record the base commit and a hash of the
full diff and any untracked app files. Any later app change makes the affected
evidence out of date. If no browser-visible output could change, explain why
instead of rerunning visual checks.

Use one result, in this order:

1. **Failed:** an applicable required check found an unresolved problem.
2. **Incomplete:** nothing failed, but an applicable required check did not run,
   has missing evidence or is out of date.
3. **Passed:** every applicable required check ran on the current version and
   passed. No High or Medium finding remains. No known alignment, padding,
   clipping or overlap defect remains at any severity.

Only **Passed** UI work can be called done, polished or ready. If the result is
Failed or Incomplete, report what remains. Other Low findings can remain if they
are listed. An approved exception can change a visual expectation. It cannot turn
broken behavior, a failed test, missing evidence or an accessibility failure into
a pass.

Review-only work can finish when the review is complete, even if the UI result is
Failed or Incomplete. Report both clearly. Do not change the app to improve its
result.

This is an instruction, not a technical merge block. Do not claim it enforced CI
or stopped a release. It does not replace a product scorecard. Do not change a
frozen rubric or past grade. Add new scored UI criteria through a new rubric version.

## Report

Include the result, exact source version, design path, framework and foundation
versions, coverage table, commands, reviewer and evidence. List findings, fixes,
retests, exceptions, remaining Low issues and checks not run.

Mark each item passed, failed, not run or not applicable, with evidence. For an
approved visual exception, mark the item passed with exception and cite it.

- [ ] The design path is recorded, and the app follows it without mixing systems.
- [ ] Required screens, roles, states, sizes and supported themes are covered.
- [ ] Page fit, clipping, overlap, alignment, spacing and content checks pass.
- [ ] Type, icons, colors and component styles match the chosen path. On the
  fallback, rendered tokens, fonts and heading styles match stock.
- [ ] Main tasks, data, permissions, errors and saved results work.
- [ ] Keyboard, focus, semantics, contrast, touch targets and reduced motion pass.
- [ ] Required checks, the build, Playwright tests and axe scans pass.
- [ ] Screenshot comparisons pass, or first captures passed independent review.
- [ ] The selected framework's applicable checks pass in the real app.
- [ ] An independent visual review passed on the current version.
- [ ] All affected checks were repeated after the last relevant change.
- [ ] Optional patterns and exceptions are recorded, in scope and verified.
