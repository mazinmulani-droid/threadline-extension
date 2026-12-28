---
version: alpha
name: Threadline
description: A quiet reading instrument that sits beside a ChatGPT conversation. One expressive element, the thread, shows where you are; everything else stays out of the way.
colors:
  primary: "#3D4FD6"
  light:
    surface: "#FFFFFF"
    surface-sunken: "#F4F5F8"
    surface-hover: "#EEF0F5"
    ink: "#171A24"
    ink-muted: "#636A7C"
    ink-faint: "#A9AEBC"
    hairline: "#E4E6EC"
    accent: "#3D4FD6"
    accent-ink: "#FFFFFF"
    accent-wash: "#ECEEFC"
  dark:
    surface: "#25262D"
    surface-sunken: "#1C1D23"
    surface-hover: "#2E2F37"
    ink: "#ECEDF2"
    ink-muted: "#9DA3B4"
    ink-faint: "#5D6170"
    hairline: "#34353D"
    accent: "#A3ADFF"
    accent-ink: "#151833"
    accent-wash: "#2E3150"
typography:
  title:
    fontFamily: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.005em
  body:
    fontFamily: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  meta:
    fontFamily: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif
    fontSize: 11.5px
    fontWeight: 450
    lineHeight: 1.3
  ordinal:
    fontFamily: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.45
    fontFeature: '"tnum" 1'
rounded:
  panel: 14px
  row: 8px
  control: 8px
  tooltip: 10px
  pill: 999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  edge: 12px
  column-gap: 12px
motion:
  open:
    duration: 160ms
    timingFunction: cubic-bezier(0.2, 0.8, 0.2, 1)
  state:
    duration: 120ms
    timingFunction: ease-out
  highlight:
    duration: 1800ms
    timingFunction: ease-out
components:
  panel:
    backgroundColor: "{colors.light.surface}"
    rounded: "{rounded.panel}"
    width: 240px
  panel-header:
    typography: "{typography.title}"
    padding: 10px 8px 6px 14px
  search-field:
    backgroundColor: "{colors.light.surface-sunken}"
    rounded: "{rounded.control}"
    height: 32px
  search-field-focus:
    backgroundColor: "{colors.light.surface}"
  prompt-row:
    typography: "{typography.body}"
    rounded: "{rounded.row}"
    padding: 6px 8px 6px 0
  prompt-row-hover:
    backgroundColor: "{colors.light.surface-hover}"
  prompt-row-current:
    backgroundColor: "{colors.light.accent-wash}"
  thread-node:
    size: 7px
  thread-node-current:
    backgroundColor: "{colors.light.accent}"
    size: 9px
  rail:
    backgroundColor: "{colors.light.surface}"
    rounded: "{rounded.pill}"
    width: 36px
  rail-tick:
    height: 2px
  rail-tick-current:
    backgroundColor: "{colors.light.accent}"
    height: 4px
    width: 22px
  edge-strip:
    width: 10px
  pill-button:
    rounded: "{rounded.pill}"
    height: 32px
  tooltip:
    backgroundColor: "{colors.light.surface}"
    rounded: "{rounded.tooltip}"
    width: 300px
---

# Threadline design system

## Overview

Threadline is a reading instrument for long conversations. Think of a book's thumb index
or a seismograph trace, not an app sidebar. It sits in the margin next to ChatGPT and has to
feel at home there: system type, hairline edges, ChatGPT's own light or dark mood. It is still
recognisably its own object, because of one element: **the thread**.

The thread is a vertical line with one node or tick per prompt. Everything above your current
position is filled in cobalt; everything after it is faint. The thread appears in every view
(list, rail, edge strip), so the user learns one picture of "where am I in this conversation".
All other choices stay quiet so the thread can carry the identity.

Audience: people with long, working conversations who need to get back to something they asked
twenty minutes ago. Primary job: find a prompt and get there in one click.

## Colors

- **Cobalt** (`primary`, `#3D4FD6` light / `#A3ADFF` dark) is the only accent. It marks the
  current prompt, the travelled part of the thread, focus rings and the jump highlight. Nowhere
  else. ChatGPT's interface is almost entirely neutral, so one chromatic colour is enough to
  read as "this is the navigator" without competing with the chat.
- **Surfaces** are white in light mode and a lifted graphite (`#25262D`) in dark mode, a step
  above ChatGPT's own dark background so the panel reads as a layer, not a hole.
- **Ink** has three strengths: `ink` for prompt text, `ink-muted` for numbers and meta,
  `ink-faint` for the untravelled thread and resting ticks.
- **Hairlines** draw every edge. Shadows only separate the panel from the page.
- Contrast: body text ≥ 7:1, muted text ≥ 4.5:1 on its surface in both modes.

## Typography

System UI font only (SF Pro on macOS, Segoe UI on Windows). This is deliberate: web fonts
would need network requests, which the extension never makes, and the system font matches
ChatGPT's own text.

| Role | Size / weight | Use |
|---|---|---|
| title | 13 / 600 | Panel heading "Prompts" |
| body | 13 / 400, line height 1.45 | Prompt previews, clamped to two lines |
| meta | 11.5 / 450 | Counts, "version 2/3", "with image" |
| ordinal | 11 / 500, tabular figures | Prompt numbers, so 9 and 10 align |

Sentence case everywhere. No all-caps labels, no letter-spaced eyebrows, no monospace.

## Layout

The panel hugs the edge of ChatGPT's main area, below its header, and never overlaps the
message column, the message box or the header. It degrades in steps as space shrinks:

```
wide             medium           narrow / tight
┌──────────┐     ┌──┐             ┌┐
│ Prompts  │     │≡ │             ││  10 px edge strip,
│ [filter] │     │· │             ││  widens to the rail
│ 1 ● text │     │━ │  ← current  ││  on hover or focus
│ 2 ◉ text │     │· │             ││
│ 3 ○ text │     │– │             └┘
└──────────┘     └──┘
expanded list    compact rail     edge strip
```

- Row grid: `[ordinal 22px][thread 14px][text 1fr]`, left aligned. The ordinal is right
  aligned against the thread so numbers line up.
- 4 px base unit. Panel padding 8 px; rows 6 px vertical; 12 px from the main area's edge.
- Default width 240 px (range 180–520), user resizable from the inner edge.

## Elevation & Depth

Two levels only.
- **Panel level**: surface plus a 1 px hairline plus a soft two-layer shadow
  (`0 1px 2px` at 6% plus `0 8px 24px` at 8% in light mode; heavier in dark mode).
- **Overlay level** (overlay list, tooltip): the same, with a deeper second shadow layer, because
  it sits over the conversation.

## Shapes

Radius follows hierarchy, not one value everywhere: panel 14, tooltip 10, controls and rows 8,
rail and pill fully round. Nodes are circles; ticks are 2 px capsules.

## Motion & Micro-interaction

- **One orchestrated moment**: when the list opens (expanded or overlay), it grows from the edge
  it is attached to (opacity 0 → 1, scale 0.98 → 1, 160 ms).
- **Responses to actions**: the current-row tint and the tick transition take 120 ms. The jump
  target gets a cobalt outline that fades over 1.8 s.
- Nothing moves on its own otherwise. `prefers-reduced-motion` removes transitions and shortens
  the highlight.

## Voice & Content Strategy

Plain, short and literal. Name things the way the user would.
- Heading: "Prompts". Search placeholder: "Filter prompts".
- Placeholders say what is going on: "Prompt 12 (not loaded yet)", "Image prompt".
- Empty search: "No prompt contains “banana”." Not "No results found".
- First run: "Threadline is on. Your prompts will appear here as you chat."
- Buttons are labelled by what they do: "Switch to compact timeline", "Move to the other side",
  "Collapse".

## Components

- **Panel header**: title, a quiet position counter ("3 of 24", or "2 matches" while
  filtering), and three icon buttons (compact view, switch side, collapse). The whole header is
  the drag handle for vertical position; double-click resets it.
- **Search field**: sunken surface, magnifier icon, turns to the surface colour with a cobalt
  ring on focus. Enter jumps to the first match; Esc clears.
- **Prompt row**: ordinal, thread node, two-line preview, optional meta line. States:
  - travelled: node filled `ink-faint`, thread segment cobalt.
  - current: row `accent-wash`, node cobalt and larger with a halo, ordinal cobalt.
  - ahead: hollow node, faint thread.
  - hover: `surface-hover`. Focus: 2 px cobalt ring.
- **Rail**: pill-shaped, 36 px wide. List button at the top, position counter, the thread with
  ticks (tick length hints at prompt length; edited prompts get a dashed tick), collapse button
  at the bottom. The travelled part of the thread is cobalt.
- **Edge strip**: the rail without chrome, 10 px wide; widens to the full rail on hover or focus.
- **Pill button** (collapsed): list icon plus prompt count.
- **Tooltip**: on marker hover or focus. Prompt number and version in meta style, then up to four
  lines of preview. It has a small pointer toward the marker.
- **Overlay list**: the expanded panel shown over the chat when there is no room beside it.
  Closes on outside click, Esc or after a jump.

## Do's and Don'ts

- Do keep cobalt for position and focus only.
- Do use `textContent` for every piece of page text.
- Do keep every view free of the message column, message box and header.
- Don't add colour coding, badges or icons per prompt beyond the meta line.
- Don't animate anything the user did not cause.
- Don't load fonts, images or styles from the network.
