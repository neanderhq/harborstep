# Framework selection

## Contents

- [Decide whether selection applies](#decide-whether-selection-applies)
- [Find a match](#find-a-match)
- [Common matches](#common-matches)
- [Apply the choice](#apply-the-choice)
- [Record the choice](#record-the-choice)

## Decide whether selection applies

Select a framework once, before the first UI build of a new React app. Keep the
choice for later screens and chats.

- **Existing or imported app:** use its recorded framework or established design.
  An app on the shadcn foundation with no framework is on the shadcn fallback.
  It must render the stock theme, even if it was built with the foundation's
  older colored default.
  Do not add a framework, change versions or restyle it during unrelated work.
  Missing metadata does not make the app new. Report it.
- **User choice:** use the framework the user names if it is compatible and covers
  the main job. If it does not, explain the conflict and ask before building. A
  mention such as "like Notion" can describe behavior, so use context.
- **Another library or stack:** follow Neander's recorded exception process. Do
  not claim framework or shadcn compliance for it.
- **Neander-managed project:** use its saved framework. If none is saved, follow
  the runtime's current selection process and installation checks. Do not edit
  project metadata to bypass them. If its result conflicts with this guide, report
  the mismatch before building.

## Find a match

Read the current [framework catalog](https://github.com/neanderhq/neander_backend/tree/main/agent-runtime/neander_agent_runtime/design_packs).
Use each manifest's `purpose`, `select_for`, `avoid_for`, `status` and `foundation`
fields. Catalog entries can change, so names in this guide are examples.

1. Describe the app's main job in one sentence. Use its primary user, record and
   repeated task. Leave out secondary features.
2. Consider the latest available release of each framework. It must be
   `reference-pilot` or `verified` and declare support for the app's foundation
   version. Neander prefers a `verified` release over a newer pilot of the same
   framework.
3. Keep only frameworks whose purpose supports the main job and core screens. A
   relevant `avoid_for` entry rules one out. Routing phrases can suggest a
   candidate, but do not override the manifest's purpose.
4. Choose as follows:
   - **One clear match:** use it, even if a few secondary screens need shadcn.
   - **Several possible matches:** use the one that covers the main job. Build the
     other screens with shadcn in that framework's style.
   - **No clear main job:** ask if the answer would change the choice. If it
     remains unclear, use the shadcn fallback.
   - **No clear match:** use the shadcn fallback.

Do not choose from one shared feature, a screenshot or a brand name alone. A
kanban view, form or table does not decide the framework. Never combine frameworks.

## Common matches

These examples reflect the catalog on 1 December 2026. The current manifest takes
precedence, except for the approved knowledge-base rule below.

| Main job | Choice |
| --- | --- |
| Manage customers, relationships, sales pipelines or data-heavy records | Attio |
| Track candidates and recruiting pipelines | Attio |
| Track engineering issues or product projects | Linear |
| Create documents in nested pages | Notion |
| Organize and edit a knowledge base | Notion, as an approved product decision |
| Publish availability and take appointments | Scheduling |
| Build forms | shadcn fallback |
| Send and sign documents | shadcn fallback |
| Track OKRs | shadcn fallback, unless managing projects is the main job |
| Use a simple kanban board | shadcn fallback |
| Use kanban for projects or issues | Linear |
| Use kanban for customer records or pipelines | Attio |

A support app with a help center is not automatically a Notion app. A CRM that
also books meetings uses Attio when managing relationships is its main job. If a
catalog change makes Notion unavailable or unsuitable for knowledge bases, report
it before choosing another path.

## Apply the choice

Use the supported foundation and framework setup. Read the selected framework's
guide, manifest and review checks. Use its installed application components, keep
framework-owned files intact and put product code in app-owned files.

If installation fails or a required file is missing, report the blocker. An
unavailable match is different from no match, so do not silently use the fallback.

`reference-pilot` means the framework is available but its review is not complete.
It can be used, but its preview tests do not prove that a new app works. Run every
applicable check in the verification guide. Do not change its status as part of
app work.

The selected release's component source and tokens show its actual styling. If
its documentation differs, report the mismatch. Do not rewrite the framework to
match a description.

## Record the choice

Before building, record the choice in the app's UI guidance or development
guidance, and in the run or task report:

- Design path, plus the framework ID, version and status if one is used
- Foundation version, when used
- The app's main job and the reason for the choice
- Close alternatives and why they were not chosen
- Screens the framework does not cover
- User-approved exceptions

This record explains the choice. It does not replace or change Neander's saved
project selection. For a review-only task, include it only in the report.
