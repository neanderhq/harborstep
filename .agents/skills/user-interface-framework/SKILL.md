---
name: user-interface-framework
description: Choose and apply the right UI framework for any new React app, clone or template, then verify it with strict layout, accessibility and visual checks. Use a matching Attio, Linear, Notion, Scheduling or other catalog framework, or stock shadcn/ui with its official neutral theme when none clearly fits. Use when building, changing, polishing or reviewing UI, including existing apps whose design must be preserved. Skip backend-only work and research that does not assess an app's UI.
---

# User interface framework

Choose the design path before building UI. A new React app uses one matching
framework on top of shadcn/ui. If none clearly fits, it uses stock shadcn/ui
alone, with its official neutral theme. Existing apps keep their established
design unless a change is in scope. Test the finished UI on every path.

## Read the relevant guidance

1. Before choosing a path, read [framework selection](references/framework-selection.md).
2. Before writing or reviewing UI, read the [full framework](references/user-interface-framework.md).
   Apply only the sections for the chosen path. For a matching framework, also
   read its own guide, manifest and review checks.
3. Before testing or reporting completion, read the [verification guide](references/verification.md).
4. Read the [optional patterns](references/optional-patterns.md) only when the user
   requests one or the app already uses it.

## Choose one path

| Situation | Path |
| --- | --- |
| Existing app on the shadcn foundation with no framework | **shadcn fallback:** it must render stock shadcn/ui, including the theme |
| Other existing or imported app | **Existing design:** keep its recorded framework, stack and look unless the user asks for a migration |
| User explicitly requests another UI library or incompatible stack | **Custom:** follow the approved exception |
| New React app with one clear framework match | **Framework:** use that framework with shadcn/ui |
| New React app with no clear match | **shadcn fallback:** compose screens from stock shadcn/ui |

Choose by the app's main job, not by keywords, secondary features or a test of
the finished UI. Do not mix frameworks. If checks fail, fix the UI. Do not switch
frameworks to get a pass.

## Required rules

On every path:

1. **Behavior:** Preserve data, permissions, validation, routes and save behavior.
2. **Consistency:** Use the chosen path's components, tokens, type, icons and spacing.
   Reuse shared parts instead of creating one-off versions.
3. **States:** Cover the applicable loading, empty, error, disabled, focus and
   long-content states at all required screen sizes.
4. **Quality:** Fix broken layouts and known alignment or padding defects. Pass
   every applicable required check before reporting UI work as done.

On the framework and shadcn fallback paths, also use genuine source-owned shadcn
components where they fit. Do not build lookalikes or add a second component library.

- **Framework path:** Follow the framework's layouts, components, type, spacing,
  colors and states. Build uncovered screens from shadcn components and the
  framework's shared styles. Do not edit framework-owned files to force the fallback
  look.
- **shadcn fallback path:** Make the app look like stock shadcn/ui: the official
  neutral theme with no changed values, the system font stack, Lucide icons, and
  default component variants, sizes, spacing, radii, shadows, focus and motion.
  The theme is monochrome: no blue or other colored buttons, links, focus rings
  or selected states, and light 1px input borders. Override the foundation's
  non-stock theme as the full framework describes. Do not add brand colors or
  copy a reference product's visual style.

## Precedence

1. The user's latest explicit request, limited to what it covers. Product behavior
   and security safeguards still apply. Record each exception.
2. This skill's path selection, shared safeguards and verification rules.
3. The chosen path's visual rules: the framework's own rules, the shadcn fallback,
   the existing design or the approved custom design.
4. Other UI guidance.

A screenshot, keyword, test failure or agent preference is not an exception.
Report conflicting guidance. Do not silently follow it or delete it.

## Workflow

1. Read the app's guidance, current changes, shared components, stylesheets,
   package files and existing design metadata.
2. Choose and record the path before changing UI. Ask only if the user's answer
   would change the choice and the app's main job is unclear.
3. Set up only what the path and task need. If a selected framework or the required
   foundation is unavailable, report the blocker. Do not silently use another path.
4. Inspect the affected screens and states. Identify whether each reference image
   is a target, a problem example, a brand asset or a behavior example.
5. Implement with the nearest existing layout and shared components. Fix shared
   problems at their source and check the affected callers.
6. Build, test, get an independent visual review, fix and retest. Follow the
   verification guide's **Passed**, **Failed** and **Incomplete** rules.
7. Report the chosen path, reason, versions, changed paths, test evidence,
   exceptions and checks not run.

For a review or comparison, report findings without editing the app. This skill
does not authorize dependency changes, migrations, merges, deployments or
publication.
