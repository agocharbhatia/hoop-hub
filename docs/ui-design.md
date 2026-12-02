# Hoop Hub interface audit

Reading this as: a redesign of an NBA research workspace for basketball fans and analysts, with a focused sports-editorial language built on shadcn.

DESIGN_VARIANCE: 5. Keep a familiar research workspace with a deliberate asymmetric starting screen.
MOTION_INTENSITY: 2. Motion only acknowledges controls and dialog state; reduced-motion preferences are honored.
VISUAL_DENSITY: 4. Keep the question, examples, and saved-work actions legible without adding marketing sections.

## Before

The desktop start screen reserves 240px for a mostly empty history rail. `margin: auto 0` vertically centers the start section and pushes the question downward as the viewport grows. Long example prompts repeat their full text across three columns. Sending an example starts a request immediately. The query action is an icon alone. History and board affordances use custom controls with dark-only colors.

The baseline heading/composer begin at y291/401 in a 1440x1000 viewport and y331/441 at 1920x1080. These are layout measurements, not usability scores.

## Direction

Use the exact requested buHQ4Zs configuration, translated faithfully for shadcn-svelte's different code enumeration. Retain SvelteKit, routes, API contracts, authentication, stored artifacts, and the Hoop Hub wordmark. Lyra's angular controls, neutral palette, blue accent, self-hosted JetBrains Mono, and Remix icons define one system. Both themes use the same semantic hierarchy.

The page is an application start screen. Stock/generated basketball imagery, fake research previews, testimonials, marketing metrics, and animation would add no task value. The supplied design skill's marketing-hero image requirement does not apply to this working product surface.

## Changes

- Remove the permanent history rail. Saved research opens in a named, focus-trapped shadcn Sheet on all screen sizes.
- Anchor the starting screen beneath a compact header. Constrain desktop width and pair the real composer with short, editable starter questions.
- Examples populate a draft. Only Ask question or Enter submits it. Preserve multiline input and draft recovery.
- Move Pin to board and export actions above the chart, based on the failed baseline pinning trajectory. Retain the actual chart snapshot and board ownership checks.
- Use real shadcn controls for board creation, notes, pinning, feedback, and login. Remove duplicate board lists.

## Evaluation boundaries

Fresh screenshot participants verify draft persistence, reopening/renaming saved synthetic research, chart pinning, and board notes. Saved-state API checks are private. Neutral continuation and model misclicks are reported. These goals do not establish live NBA answer correctness or human usability. A separate production smoke verifies real submission, streaming, and persistence after deployment.

## Follow-up from the first rebuilt batch

Moving history out of the permanent rail fixed empty-state spacing and preserved reopening, but renaming became harder to discover. Active saved research now exposes its title and an inline Rename action. The title editor captures a draft, reports server errors without discarding it, and closes only after the normal API saves.

Starter examples preserve an existing typed draft unless replacement is confirmed. Examples are disabled while the workspace is busy. The visible Ask question label is also its accessible name.
