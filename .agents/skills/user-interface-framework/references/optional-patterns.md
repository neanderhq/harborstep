# Optional interface patterns

These patterns are not shadcn fallback defaults. Use one only when the user requests it or it is
already part of the app's recorded design. The feature must also exist or be in
scope. Keep each visual change scoped, and follow the chosen design path otherwise. A
matching framework's equivalent component takes precedence.

## Contents

- [Navigation and filters](#navigation-and-filters)
- [Progressive creation and read-first drawers](#progressive-creation-and-read-first-drawers)
- [Whole-surface dragging](#whole-surface-dragging)
- [Branded and shimmer loading](#branded-and-shimmer-loading)

## Navigation and filters

- For a full-width top bar, use `bg-background` and keep page padding separate.
  Avoid a padded parent that insets the bar. Let actions wrap.
- For white header actions, use the `outline` Button. The default `secondary`
  variant is gray. Do not redefine it.
- Use Tabs for a Board and Calendar switch. Connect each trigger to its panel and
  keep the default active style.
- Place visible, associated labels above filters. A label multiselect can use a
  Popover with Checkbox items. Show its selection count, reset action and empty
  state.
- Preserve OR and AND matching. For example, matching any selected label can be
  combined with search and due-date filters. Styling changes must not alter
  matching, counts or reset behavior.
- If the user requests gray dropdown surfaces, use a scoped variant on the
  portalled content. Do not change `popover` globally.
- If the user requests softer column edges, remove only those strokes. Keep
  useful separators, focus and errors.
- Use the destructive menu-item variant for destructive actions. Keep its text
  and icon destructive in every state. Do not change filled destructive Buttons.

## Progressive creation and read-first drawers

- For progressive creation, reveal the input after the Add action. Move focus to
  it and preserve drafts, validation, cancellation and duplicate protection.
- Use a right Sheet for a read-first drawer. Show titles and descriptions as text.
  People with edit permission can activate inline editing by pointer or keyboard.
  Read-only users get no edit activation.
- A detail drawer may use about 90% of the desktop viewport, with a sensible
  maximum width. Use full width on phones. This does not apply to other dialogs.
- Use one accessible dialog title, one focus trap, a reachable close action and
  a scrollable body. Keep nested menus and selects usable.
- Every close path must respect validation and saving. Flush pending autosaves,
  wait for writes and keep invalid or failed drafts. Autosave must not take focus
  from the next field.
- After closing, return focus to the source item or a useful nearby target if it
  no longer exists. Edit clicks must not trigger card opening or outside close.

## Whole-surface dragging

- If whole-surface dragging is requested, cards and columns can drag from their
  noninteractive areas without a visible grip. Keep existing tag alignment.
  Finishing or canceling a drag must not open a card.
- Exclude buttons, links, fields, labels, editable text, menus and dialogs from
  dragging. Do not nest interactive elements.
- Use an activation threshold for pointers and a long press for touch. Preserve
  scrolling, keyboard movement, cancellation and Move actions.
- Use one ordering rule for the visible insertion point and saved position. Adjust
  for source removal, and map filtered neighbors to the full saved order. Never
  save a filtered index as the full index.
- Hovering must not save changes. Cancellation preserves the order, and failed
  optimistic moves restore it. Keep focus and announce pickup, movement, drop and
  cancellation.
- Test moves before and after items, within and between lists, into empty or fully
  filtered lists, and after reload.

## Branded and shimmer loading

- If shimmer is requested, use a shared Skeleton variant and neutral tokens. Keep
  the content shape, status announcement and reduced-motion behavior.
- If a branded full-page loader is requested, center the supplied logo on
  `bg-background`. Show no other visual content, and include a visually hidden
  loading status. If the user explicitly wants a spinning logo, stop it for
  reduced motion.
- Limit it to real full-document loading. Do not replay it for route changes or
  saves, and do not add a minimum duration. Check the framework's actual loading
  behavior.
- Reuse the supplied artwork with its transparency and proportions. Generate
  favicon sizes without stretching, and check the rendered browser icon. Avoid
  repeating an accessible product name.
