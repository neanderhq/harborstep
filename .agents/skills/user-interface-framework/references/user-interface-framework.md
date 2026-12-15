# User interface framework: full rules

## Contents

- [How these rules apply](#how-these-rules-apply)
- [Source of truth](#source-of-truth)
- [Colors](#colors)
- [Typography](#typography)
- [Icons](#icons)
- [Components](#components)
- [Layout, spacing and surfaces](#layout-spacing-and-surfaces)
- [States, motion and accessibility](#states-motion-and-accessibility)
- [Protected behavior](#protected-behavior)
- [Exceptions](#exceptions)

## How these rules apply

Choose a path with [framework selection](framework-selection.md) first.

| Section | Framework | shadcn fallback | Existing or custom design |
| --- | --- | --- | --- |
| Source of truth | Yes | Yes | Only when the app uses this foundation |
| Colors | Stock shared tokens for a new app; framework rules elsewhere | Yes | Use its established design |
| Typography | Framework rules | Yes | Use its established design |
| Icons | Framework rules; Lucide for uncovered screens | Yes | Use its established design |
| Components | Framework components first, then shadcn | Yes | Use its established components |
| Layout, spacing and surfaces | Framework rules | Yes | Use its established design |
| States, motion and accessibility | Framework visuals with the shared safeguards | Yes | Established visuals with the shared safeguards |
| Protected behavior | Yes | Yes | Yes |
| Exceptions | Yes | Yes | Yes |

The shared safeguards are the rules in States, motion and accessibility for
content, errors, focus, keyboard use, labels, announcements, contrast, touch
targets and reduced motion. The other rules there describe fallback visuals.

An existing app on the shadcn foundation with no framework uses the shadcn
fallback column, so it must render the stock theme. The foundation's generated
default (blue primary, dark input borders, Inter) is not a design decision. Only
a recorded, explicit user request for a brand color or font is an exception.

For an existing app that is not React or has no shadcn foundation, keep its
stack. Review it against its own design and the shared safeguards. Report the
differences from stock shadcn as a migration recommendation. Do not fail it only
for lacking the foundation, and do not migrate it without an explicit request.

Framework rules come from the selected release. Some frameworks use the app's
shared color tokens, while others have their own colors and fonts. For a new app,
set the shared tokens to the stock values below, then let the framework inherit or
override them as designed. Do not edit framework tokens or files to make them
stock. Apply an approved brand color only through supported app or framework
theme settings.

If this guide conflicts with the selected framework's visual rules, follow the
framework. Its visual choices do not waive the shared safeguards or verification.

## Source of truth

The target look is **stock shadcn/ui**: the official `new-york-v4` components and
the official `neutral` theme at upstream revision
[`4aaea19d`](https://github.com/shadcn-ui/ui/tree/4aaea19d9cff3e0908e12a8c1d504b8c5ec34610/apps/v4/registry/new-york-v4/ui),
with no custom colors, fonts, radii, shadows or component styling. If the app or
its framework records a different revision, use that revision's stock values.

Neander's shadcn foundation (`shadcn@1.0.0`) delivers those components. Follow the
[foundation guide](https://github.com/neanderhq/neander_backend/blob/main/docs/trds/shadcn-foundation-for-new-apps.md)
and the app's supported setup. In Clone Lab, use its
[repository setup](https://github.com/neanderhq/clone-lab/blob/main/.agents/skills/clone-lab/references/repositories.md#verify-the-ui-foundation).
Expect `style: new-york`, `baseColor: neutral`, `cssVariables: true` and
`iconLibrary: lucide` in `components.json`. A matching configuration does not
prove that the app imports the components or renders the stock theme.

The foundation's generated theme is **not** stock. It uses zinc grays, a blue
primary, colored charts, Inter, a 14px body size, a smaller radius and global
heading styles. For a new app, override its tokens in the app's recorded global
stylesheet with the values in this guide. This is a customer-owned source edit.
Do not regenerate the theme, edit the foundation's own files, edit its recorded
inputs or replace its components. Keep its imports, token names, `.dark` block,
licenses and notices.

Some foundation components also differ slightly from stock. For example, its
destructive Button and Badge darken with `brightness-95` instead of stock
`/90` opacity. Use them as delivered and list the difference in the report.
Do not fork a component only to match stock.

## Colors

Use the official neutral theme exactly as published in the
[pinned themes file](https://github.com/shadcn-ui/ui/blob/4aaea19d9cff3e0908e12a8c1d504b8c5ec34610/apps/v4/registry/themes.ts).
Do not adjust any value, including for contrast.

| Token | Light | Dark |
| --- | --- | --- |
| `background` | `oklch(1 0 0)` | `oklch(0.145 0 0)` |
| `foreground`, `card-foreground`, `popover-foreground` | `oklch(0.145 0 0)` | `oklch(0.985 0 0)` |
| `card`, `popover` | `oklch(1 0 0)` | `oklch(0.205 0 0)` |
| `primary` | `oklch(0.205 0 0)` | `oklch(0.922 0 0)` |
| `primary-foreground` | `oklch(0.985 0 0)` | `oklch(0.205 0 0)` |
| `secondary`, `muted`, `accent` | `oklch(0.97 0 0)` | `oklch(0.269 0 0)` |
| `secondary-foreground`, `accent-foreground` | `oklch(0.205 0 0)` | `oklch(0.985 0 0)` |
| `muted-foreground` | `oklch(0.556 0 0)` | `oklch(0.708 0 0)` |
| `destructive` | `oklch(0.577 0.245 27.325)` | `oklch(0.704 0.191 22.216)` |
| `border` | `oklch(0.922 0 0)` | `oklch(1 0 0 / 10%)` |
| `input` | `oklch(0.922 0 0)` | `oklch(1 0 0 / 15%)` |
| `ring` | `oklch(0.708 0 0)` | `oklch(0.556 0 0)` |
| `chart-1` | `oklch(0.87 0 0)` | `oklch(0.87 0 0)` |
| `chart-2` | `oklch(0.556 0 0)` | `oklch(0.556 0 0)` |
| `chart-3` | `oklch(0.439 0 0)` | `oklch(0.439 0 0)` |
| `chart-4` | `oklch(0.371 0 0)` | `oklch(0.371 0 0)` |
| `chart-5` | `oklch(0.269 0 0)` | `oklch(0.269 0 0)` |
| `sidebar` | `oklch(0.985 0 0)` | `oklch(0.205 0 0)` |
| `sidebar-foreground` | `oklch(0.145 0 0)` | `oklch(0.985 0 0)` |
| `sidebar-primary` | `oklch(0.205 0 0)` | `oklch(0.488 0.243 264.376)` |
| `sidebar-primary-foreground` | `oklch(0.985 0 0)` | `oklch(0.985 0 0)` |
| `sidebar-accent` | `oklch(0.97 0 0)` | `oklch(0.269 0 0)` |
| `sidebar-accent-foreground` | `oklch(0.205 0 0)` | `oklch(0.985 0 0)` |
| `sidebar-border` | `oklch(0.922 0 0)` | `oklch(1 0 0 / 10%)` |
| `sidebar-ring` | `oklch(0.708 0 0)` | `oklch(0.556 0 0)` |

Set `--radius` to `0.625rem`. The dark `sidebar-primary` is blue in the official
theme. Keep it.

The stock theme is monochrome. Apart from `destructive`, the dark
`sidebar-primary` and user data colors, everything is gray, black or white:

- Primary buttons, selected states, links, progress bars, focus rings, the
  current date and save status use `primary`, `foreground` or `ring`. They are
  never blue or another brand color.
- Links use `text-foreground` or `text-primary` with an underline, not a colored
  link style.
- Input, select and textarea borders use `input`, a light 1px gray
  (`oklch(0.922 0 0)` in light mode). Never darken them with the foundation's
  `#71717a` or any other darker value. Visible labels and the focus ring carry
  the affordance instead.

The foundation's components also read these tokens, which stock does not define.
Set them to these values so the components render like stock:

| Token | Light and dark | Stock equivalent |
| --- | --- | --- |
| `brand-accent` | `var(--primary)` | No brand color |
| `primary-hover` | `color-mix(in oklab, var(--primary) 90%, transparent)` | `hover:bg-primary/90` |
| `primary-active` | `var(--primary-hover)` | No separate active color |
| `destructive-foreground` | `oklch(1 0 0)` | `text-white` |

Stock shadcn has no success or warning colors. Do not use the foundation's
`success` or `warning` tokens. Show status with text plus a stock Badge or Alert
variant.

- Style interfaces with semantic utilities such as `bg-background`,
  `text-foreground`, `text-muted-foreground`, `border-border` and `bg-primary`.
- Pair each surface with its foreground token. `muted` is a surface color, so
  secondary text uses `muted-foreground`. At normal text sizes, use that text on
  `background` or `card`. Its light contrast on `muted` is below 4.5:1.
- The shadcn `accent` token is a neutral interaction surface, not a brand color.
- Do not add brand colors, gradients, tinted neutrals or colored shadows. Do not
  put hex, RGB, OKLCH or palette utilities such as `bg-blue-600` in interface code.
  Raw values belong only in the theme tokens. Official component source, such as
  a dialog overlay, may contain its own raw values.
- Keep supplied logos, artwork and user-authored content unchanged. Meaningful
  data colors, such as user-selected labels, can stay. Charts use chart tokens by
  default. Make each series clear without relying on color alone. `chart-1` is
  too light to be the only cue on white.
- Support light and dark tokens. Do not add a theme switcher unless requested.

## Typography

Stock shadcn/ui ships no font. Use Tailwind's default sans-serif system stack for
all text, with no web font, serif or display face. Override the foundation's
type tokens with these values:

| Token | Value |
| --- | --- |
| `--font-body`, `--font-heading-family` | `ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"` |
| `--body-size` | `1rem` |
| `--body-leading` | `1.5` |

Components set their own text sizes, mostly `text-sm`. The foundation also styles
`h1` to `h4` globally with its own size and letter spacing. Give every heading
explicit role classes from this table so stock sizes apply. Do not add global
element selectors to undo the foundation's styles.

| Role | Classes |
| --- | --- |
| Page title | `text-2xl font-semibold tracking-tight` |
| Section title | `text-lg font-semibold tracking-normal` |
| Card or dialog title | The component's default title, unchanged |
| Body and table text | `text-sm` |
| Form label | `Label` or `FieldLabel` default |
| Helper text | `text-sm text-muted-foreground` |
| Compact metadata | `text-xs text-muted-foreground` |

- Use standard Tailwind sizes and weights 400, 500 and 600. Do not go below
  `text-xs`. Long-form content may use larger standard sizes.
- Keep responsive input sizes from the component source.
- Keep heading levels in order. Do not choose a heading level for its size.
- Use sentence case and avoid decorative uppercase or letter spacing.
- Use tabular numbers where people compare values.

## Icons

- Import interface icons from `lucide-react` and keep the default stroke.
- Let controls apply their default icon size, usually `size-4`. Use `size-5` for
  larger interface symbols. Keep smaller sizes set by the official components.
- Use one icon for each meaning throughout an app. Do not add icons for decoration.
- Give icon-only controls an accessible name and a Tooltip. Hide decorative icons
  from assistive technology.
- Supplied brand logos are assets, not interface icons.

## Components

Check the app's components before adding one. The foundation includes Button,
Field, Input, Label, Textarea, Checkbox, RadioGroup, Switch, Select, Dialog,
AlertDialog, DropdownMenu, Popover, Tooltip, Tabs, Card, Badge, Table, Skeleton,
Alert and Separator.

| Need | Use |
| --- | --- |
| Action | Button with an official variant and size |
| Form | Field with Label, the matching control, help and error text |
| One choice from a list | Select, or RadioGroup for a few visible choices |
| Searchable choice | Combobox, or Command in a Popover |
| Boolean | Checkbox for a choice, Switch for an immediate setting |
| Date | Calendar in a Popover, or an existing accessible native date input |
| Related views | Tabs |
| Short focused task | Dialog |
| Side panel | Sheet |
| Destructive confirmation | AlertDialog |
| Action menu | DropdownMenu |
| App navigation | Sidebar or NavigationMenu, when the app needs it |
| Records | Table, with Pagination when needed |
| Person or organization | Avatar with a fallback |
| Status | Badge with text, not color alone |
| Chart | shadcn Chart |
| Initial content loading | Skeleton |
| Inline pending action | Button with Spinner and clear text |
| No content | Empty with one useful action when available |
| Persistent problem | Alert, with a recovery action when available |
| Brief confirmation | Sonner |

To add a missing component:

1. Use the official `new-york-v4` source at the foundation's upstream revision.
   Include the official components it depends on.
2. Adapt only its imports and required framework wiring. Keep attribution. Follow
   the app's primitive library and aliases.
3. Add only its required dependencies, using the app's package manager. Review
   the manifest and lockfile changes. Get authorization for an existing app if
   the current request does not cover new dependencies.
4. Do not run `shadcn init`, overwrite existing components or use an unpinned
   CLI. Neander's foundation delivery never uses the shadcn CLI.

Do not use raw HTML controls, custom dialogs or styled `div` elements where a
shadcn component fits. Native elements inside components, native file and color
pickers, and specialized editors are fine. Build domain components from these
primitives. If no component fits, make the smallest accessible composition and
explain why.

Put a necessary reusable change in an app-owned shared variant and check its callers. Do not
restyle primitives through global element selectors, descendant rules, inline
styles or `!important`. Include portalled menus and dialogs when checking styles.

## Layout, spacing and surfaces

- Use Tailwind's spacing scale: `gap-2` inside related controls, `gap-4` between
  fields, `gap-6` between sections, and `p-4 md:p-6` for page padding. Preserve
  component spacing. Avoid arbitrary values unless the domain layout needs them.
- Use the default 36px single-line controls (`h-9`). Align controls in the same
  row. Use official size variants when context needs them. Keep touch actions
  at least 44 by 44 CSS pixels on phones. Extend the hit area, not the visible
  control, and keep it from overlapping another target.
- Use white page and card surfaces in light mode. Use `muted` for intentional
  grouping, not for the whole page. Use Card for a distinct group, not every
  section. Avoid nested cards.
- Keep the default borders, radii and restrained shadows. Do not add heavy
  outlines, floating labels or labels that cut through borders.
- Let the parent own the app shell, page heading and outer spacing. Do not
  duplicate them in child screens.
- Put one clear primary action in each task area. Use secondary, outline or ghost
  variants for supporting actions.
- Wrap or stack controls on narrow screens. Avoid horizontal page scrolling.
  Scroll a wide table or board inside its own region. Keep dialogs and their
  actions reachable on short screens.
- Choose layout and density for the workflow. Consistency does not mean every
  app needs the same sidebar, dashboard or board.

## States, motion and accessibility

- Match Skeletons to the content's shape and reserve its space. Use the default
  pulse animation. Do not add shimmer, splash screens or artificial delays by
  default.
- Keep existing content visible during updates when possible. Show progress next
  to the affected action and prevent duplicate submissions.
- Put field errors beside their fields. Keep entered data after a failure. Use
  Alert for a form or page problem. Do not rely on a toast for information people
  need to keep.
- Distinguish no data, no matching results, no permission and failed loading.
- Keep default hover, active, focus, disabled, invalid and destructive states.
  Never remove a visible focus indicator.
- Use the primitives' keyboard behavior, focus trapping and focus return. Do not
  add competing Escape handlers or focus traps. Give dialogs an accessible title.
- Preserve labels, error associations, status announcements, contrast and reduced
  motion. The native input border is subtle, so inputs also need visible labels
  and clear focus. Report any remaining contrast gap. Do not claim WCAG compliance
  from token checks alone.
- On phones, controls need a 44 by 44 CSS pixel touch target that does not overlap
  another target. Links within text are exempt. The visible control can be smaller.

## Protected behavior

Refine the presentation without changing the product contract. Preserve routes,
deep links, data ownership, authentication, authorization and server validation.
Keep autosave, pending edits, retries, idempotency, optimistic rollback and status
feedback. Do not add a decorative Save button to an autosaving form or report
success before the operation completes. Hiding a control does not enforce
permission.

Preserve navigation, upload, document preview and signing safeguards where they
exist. Mark absent features not applicable. Do not invent them. Use fictional data,
isolated databases and private evidence. In Clone Lab, follow its evidence rules.

## Exceptions

An exception needs an explicit user request. For an incompatible stack, also
follow Neander's foundation exception process. Keep it as narrow as the request,
and do not turn it into a new global default.

Record the request or its source, affected surfaces, reason and implementation in
the app's UI guidance if it has one, otherwise in its development guidance. Also
include it in the run or task report. A request for one blue button does not
change `primary`. A colored logo does not create an app accent.

If an existing app differs from its recorded design path, look for a recorded user
decision. Keep an explicit exception within its scope. Report other differences,
and fix them only when the current task includes that work. An existing app does
not need to match the fallback unless that is its recorded path or the user asks
for that migration. An app on the shadcn foundation with no framework is on the
fallback path.
