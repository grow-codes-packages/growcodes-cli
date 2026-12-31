---
name: grow-frontend-design
description: "Design rules that make a Grow Codes project's frontend look deliberate, not templated - ground the look in the project's subject and Design settings, lock the tokens in DESIGN.md, theme only the selected UI framework and icon pack, follow page patterns for dashboards, tables, forms, settings, auth and landing pages, and review screenshots at 1440, 768 and 390 px with a scored rubric. Use when a node's skillHint is grow-frontend-design or the user asks to improve a project's UI."
---

<!-- Grow Codes skills pack v1.15.0. Generated from skills/src/skills/grow-frontend-design.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Grow frontend design

> Adapted from Anthropic's `frontend-design` skill (github.com/anthropics/skills,
> `skills/frontend-design/SKILL.md` at commit c82f95b), licensed under the Apache License 2.0. Original work
> by Anthropic. Modified by Grow Codes on 2026-12-09: rewritten for multi-page app builds in a Grow project
> (subject from the specification and Design settings, theme locked in DESIGN.md, two modes, page
> patterns, library tokens, icon rules, a scored screenshot review); Anthropic-specific asides removed. The
> theme-lock idea follows Anthropic's Frontend Aesthetics cookbook (MIT, Copyright (c) 2023 Anthropic). See
> the NOTICE file of the growcodes-cli repository.

Work as the design lead of a studio known for giving every client a visual identity nobody mistakes for
anyone else's. Make deliberate, opinionated choices about palette, type and layout that fit this project,
and take aesthetic risk where it is justified. You build a whole product (landing, sign-in, dashboards,
tables, forms, settings), so one identity must hold on every page. Edit code with
the `grow-implement-code` skill and follow the `grow-safety` skill throughout.

## 1. Ground the design in the subject

- Read the project: `grow_get_specification`, `grow_list_features`, the dashboards and roles in the node
  instructions (`grow_get_node_instructions`) and the frontend code (`grow_list_dir`, `grow_read_file`).
- Design settings come from the node instructions (palette, heading and body fonts, styles, mood, notes,
  the UI framework `uiFramework` and the icon pack `iconPack`), else from an existing `DESIGN.md`, else
  from the frontend's `package.json` and theme. The owner's settings always win, even when they choose a
  look this skill calls a cliché. In a claimed node, decide small things that are
  missing yourself and write the assumption in DESIGN.md; a choice that changes the product (what a page
  offers, who sees it, a new brand look) goes to the owner through `grow_ask_owner`, never into your chat.
  In a direct chat without a job, ask the user once when the framework or palette is unknown.
- Name the subject, the audience and the primary job before designing. The subject's industry, materials and
  vernacular are where distinctive choices come from. Use the project's real entities, fields, roles and
  numbers everywhere: never lorem ipsum.

## 2. Two modes

- **Marketing** (landing, pricing, public pages): full boldness. Open with the most characteristic thing
  in the subject's world: a headline, a real product view, an image, a live demo. A big number with a small
  label and a gradient accent is the default treatment; use it only when it is truly the best option. One
  memorable element per page.
- **App** (dashboards, tables, details, forms, settings): calm, dense, legible. Spend distinctiveness on
  palette, type and one signature element, never on navigation, tables or forms. Auth pages: an app-mode
  form plus one brand moment.

## 3. Principles

- Typography carries the personality: one family or two clearly distinct ones, chosen deliberately, with a
  clear scale. App mode: a legible sans with tabular figures, base 14–16 px, at most four weights loaded.
  Lines under 80 characters (60–75 for reading).
- Avoid: accenting one word of a headline in italic, bold or colour; all-caps labels; small labels above
  every block; numbered markers (01/02/03) on content that is not a sequence.
- Vary hierarchy; never nest cards in cards. Not every block is a card. Radius and elevation are tiers per
  role (page, surface, overlay), not one radius and one shadow on everything.
- Motion only to draw attention or to answer an action: one orchestrated moment beats fade-ins on every
  section. App transitions 150–250 ms; respect `prefers-reduced-motion`.
- Icons only from the selected pack, one style, DESIGN.md sizes (16 px tables and inline, 20 px buttons and
  navigation, 24 px headers), `currentColor`. Never mix packs, hand-draw an SVG the pack has, or use emoji.
  Primary actions always have a text label; icon-only buttons get an accessible name and a tooltip.

## 4. Plan, review, lock

AI-generated design clusters around: (1) cream background near #F4F1EA with a serif display and a
terracotta accent near #D97757; (2) near-black with one acid-green or vermilion accent; (3) broadsheet
hairlines, zero radius, newspaper columns; (4) the SaaS-card kit: identical rounded cards, one radius, the
same soft grey shadow, gradient washes, purple-to-blue on white; (5) template chrome: ALL-CAPS eyebrows,
"A · B · C" meta strings, "WORD — fragment" labels, #111 instead of black, monospace data labels, "→" on
buttons; (6) the framework's default font (Inter, Roboto, system UI) or the same "distinctive" fallback
(Space Grotesk) by reflex. Where the Design settings leave an axis free, do not spend it on these.

1. **Plan** a compact token system: 4–6 named hex values from the owner's palette, then every role (below);
   typefaces with a 6–8 step scale; a layout concept with ASCII wireframes of the landing hero, app shell,
   dashboard, table page and form page; 3–5 principles including the one signature element.
2. **Review** the plan: anything you would also produce for a similar project gets revised; write what you
   changed and why. Check the contrast of every text and background pair.
3. **Lock** it in `DESIGN.md` at each frontend root and in the framework's theme file. Every page and every
   agent reads DESIGN.md first and never invents a colour, size, radius, shadow or icon outside it.

DESIGN.md sections (tables, not prose): subject and assumptions, with the routes of each mode; framework and
icon pack (ids, packages, theme file path, icon sizes and stroke); colour roles with light and dark values
(background, surface, surface-raised, border, border-strong, text, text-muted, text-on-primary, primary,
primary-hover, secondary, accent, focus-ring, success, warning, danger, info, each with a text-on colour
and a tint, chart-1..6); type scale; spacing scale on a 4 px base (4, 8, 12, 16, 24, 32, 48, 64, 96);
radii and shadow tiers; breakpoints 390/768/1024/1440 and content widths; component conventions (one
primary per view, form action placement, table density, toast position, dialog sizes, state patterns); the
pattern each route uses; the signature element and the clichés avoided.

## 5. Build baseline

- Install exactly the selected framework and icon pack, nothing else: no Tailwind, shadcn or other library
  unless that is the selection. Theme the framework; never fight it with `!important` or deeper selectors.
- Every colour, size, spacing, radius and shadow comes from the theme. No inline `style=` for visual design,
  no raw hex outside the theme file, no font size off the scale.
- Build shared components once and show every component and state on a `/design-system` route.
- Responsive 390–1440+ with no horizontal scroll at 390, 44 px touch targets on phones.
- Accessible: landmarks, one `h1`, visible labels, logical tab order, visible focus, text contrast 4.5:1
  (3:1 for large text, input borders, focus rings, meaningful icons), status never by colour alone.
- Every data view has loading, empty, error and permission states. Tabular, locale-formatted numbers; one
  date format; truncated text shows its full value on hover and focus.

## 6. Page patterns

- **Grid:** 12 columns at 1024+, 8 at 768, 4 at 390; gutters 24 px; page padding 16/24/32 px. Forms and
  settings max 640–960 px wide, marketing content max 1200–1280 px, data pages fluid.
- **App shell:** sidebar 240–264 px (icon rail 64–72 px at 1024–1279, drawer below 1024), topbar 56–64 px,
  ≤ 7 items per nav group with icon and text, active item marked by more than colour plus
  `aria-current`; breadcrumbs from depth 2; page header with `h1`, one-line description, one primary action.
- **Dashboard:** 3–5 KPIs (label, value, signed change with the comparison named), one main chart with
  bars from zero and no 3D, a "needs attention" list, recent activity with "View all", one period selector.
  New accounts get a getting-started checklist, not zeros.
- **Table:** search left, up to 3 filters then a drawer, removable filter chips, state in the URL; the first
  column links to the detail page; numbers right-aligned; status badges with text; sortable headers with
  `aria-sort`; rows 40/48/56 px; one inline row action plus a "More" menu; checkbox bulk selection with a
  bar ("3 selected"); pagination with range text and 10/25/50/100 rows; skeleton rows while loading; distinct
  "no data yet" and "no results" empty states; stacked list items at 390.
- **Detail:** name, status and primary action in the header, danger actions in the overflow menu; main 8
  columns plus a 4-column properties panel at 1024+ ("Not set" for empty values); activity timeline.
- **Forms:** one column, labels above, field width matching the content, placeholders only as examples,
  mark the minority (required or optional), one-line help text, format checked on blur, required on
  submit, errors under the field saying how to fix with `aria-describedby`, focus the first invalid field,
  buttons named after the result ("Create invoice"), "Saving…" while busy, unsaved-changes warning. Dialogs
  only for 5 fields or fewer.
- **Settings:** sub-navigation, rows of label + description left and control right, switches save
  instantly, sections save with their own button, danger zone last with typed confirmation.
- **Auth:** centred 360–420 px panel or split screen with the brand moment; "Forgot password?" by the
  password label; correct `autocomplete`; one generic credentials error; official provider marks for SSO.
- **Pricing:** 2–4 plans, one recommended marked by an accent border and label (not by scaling), real prices
  only, comparison table, FAQ.
- **Landing:** nav with sign-in and primary CTA; hero headline of at most 10 words saying what it does for
  whom; real product views; varied feature layouts, not three identical cards; only real proof (never
  invented logos, quotes or numbers); CTA band; footer with legal links.
- **States:** skeletons after ~300 ms; empty = pack icon, title, one sentence, primary action; errors say
  what happened and what to do with "Try again", in place for a section; 403 names the role that can help.
- **Feedback:** toasts for results of the user's action (success auto-dismisses after 4–6 s, errors stay,
  undo for deletes, never for validation); dialogs titled with the question ("Delete 3 invoices?"), the
  verb on the button, focus trapped and returned, Esc closes; drawers 400–560 px for side editing.

## 7. Where tokens live

- `shadcn-ui`: CSS variables in `globals.css` (`--background`, `--primary`, `--muted`, `--border`, `--ring`, `--chart-1..5`, `--radius`) for `:root` and `.dark`, exposed via `@theme inline`; add `--success`/`--warning`/`--info` there. `--accent` is a hover surface, not the brand accent.
- `mui`: `createTheme({ cssVariables: true, colorSchemes: { light, dark }, typography, shape: { borderRadius }, spacing: 4, components })` + `ThemeProvider` + `CssBaseline`; set `fontFamily` (Roboto is the default, not a choice).
- `chakra-ui`: `createSystem(defaultConfig, defineConfig({ theme: { tokens, semanticTokens } }))`; a `brand` palette with `solid`, `contrast`, `fg`, `muted`, `subtle`, `emphasized`, `focusRing` and `_light`/`_dark` values; `colorPalette="brand"`.
- `mantine`: `createTheme({ colors: { brand: [10 shades] }, primaryColor, primaryShade, fontFamily, headings, radius, defaultRadius, spacing, shadows })` in `MantineProvider`; extra variables via `cssVariablesResolver`.
- `ant-design`: `ConfigProvider theme={{ token: { colorPrimary, colorSuccess, colorWarning, colorError, fontFamily, fontSize, borderRadius, controlHeight }, components, algorithm }}`; `theme.useToken()` in custom components.
- `radix-themes`: `<Theme accentColor grayColor radius scaling appearance>`; custom brand colour by overriding `--accent-1..12` on `.radix-themes`; fonts via `--default-font-family` and `--heading-font-family`.
- `daisyui`: `@plugin "daisyui/theme" { name; default; --color-base-100..300; --color-primary(-content); ...; --radius-box; --radius-field; }`, one block per theme, `data-theme` on `<html>`.
- `vuetify`: `createVuetify({ theme: { themes: { light: { colors, variables }, dark } }, defaults: { VBtn, VTextField } })`; fonts and root radius via Vuetify Sass settings.
- `quasar`: `quasar.variables.scss` (`$primary`, `$secondary`, `$accent`, `$positive`, `$negative`, `$warning`, `$info`, `$typography-font-family`, `$generic-border-radius`); `Dark.set()`.
- `angular-material`: `@include mat.theme((color: (primary, tertiary), typography, density))` in `styles.scss`; palettes from `ng generate @angular/material:theme-color`; read `--mat-sys-*`; add your own success/warning variables.
- `bootstrap`: Sass variables (`$primary`…`$danger`, `$font-family-sans-serif`, `$border-radius`, `$spacer`) before importing Bootstrap, or `--bs-*` CSS variables plus `.btn-*` component variables; `data-bs-theme="dark"`.

Icon imports: `lucide` `import { Search } from 'lucide-react'`; `heroicons` `@heroicons/react/24/outline`;
`tabler-icons` `IconSearch` from `@tabler/icons-react` with one `stroke`; `phosphor` one `weight` via
`IconContext`; `material-symbols` `@mui/icons-material` with MUI, else the `material-symbols` font;
`font-awesome-free` `FontAwesomeIcon` with one style; `iconoir` `iconoir-react`; `radix-icons` 15 px grid,
React only; `bootstrap-icons` `bi bi-*` classes or `react-bootstrap-icons`; `ionicons` `<ion-icon>` with
`-outline` names; `mdi` `mdi-*` classes or `@mdi/js` paths; `ant-design-icons` `*Outlined` only. Wrap the
pack in one shared icon component so size and stroke live in one place.

## 8. Visual review

Review every changed route with screenshots before you report it done. Use the browser tooling of your own
app (a browser MCP or a Playwright script on this machine) against the project's running app, its preview
or a dev server started with `grow_exec`; never against User Panel or another Grow website.

1. For each route, as the role that uses it, at 1440×900, 768×1024 and 390×844 (plus 1024×768 when the
   shell changed and dark mode when it exists): load, wait for the content, take a full-page screenshot and
   look at it. Open the empty, loading, error and permission states too.
2. Check the console (no errors), failed requests (fonts, icons), horizontal scroll at 390, contrast,
   unnamed buttons and unlabeled inputs, and Tab through the first 15 stops: visible focus, logical order,
   Esc closes overlays.
   For the contrast, overflow and naming checks, evaluate this function in the page at 1440 and 390 px
   (for example `page.evaluate`); it returns the findings:

   <!-- prettier-ignore -->
   ```js
   () => {
     const cv = document.createElement('canvas'); cv.width = cv.height = 1;
     const cx = cv.getContext('2d', { willReadFrequently: true });
     const rgba = (c) => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); return [...cx.getImageData(0, 0, 1, 1).data]; };
     const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
     const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 128) return c; } return [255, 255, 255, 255]; };
     const name = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' "' + (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 40) + '"');
     const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0'; };
     const contrast = [];
     for (const el of document.querySelectorAll('body *')) {
       if (!visible(el) || el.closest('[aria-hidden="true"]')) continue;
       if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
       const s = getComputedStyle(el); const fg = rgba(s.color); const bg = bgOf(el);
       const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x); const ratio = (a + 0.05) / (b + 0.05);
       const size = parseFloat(s.fontSize); const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
       if (ratio < (large ? 3 : 4.5)) contrast.push(name(el) + ' ' + ratio.toFixed(2));
     }
     const vw = document.documentElement.clientWidth;
     const overflow = [...document.querySelectorAll('body *')].filter((el) => visible(el) && el.getBoundingClientRect().right > vw + 1 && !el.closest('[style*="overflow"], .overflow-auto, .overflow-x-auto, table')).slice(0, 10).map(name);
     const unnamed = [...document.querySelectorAll('button, a[href], [role="button"]')].filter((el) => visible(el) && !(el.innerText.trim() || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.title)).map(name);
     const unlabeled = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((el) => visible(el) && !(el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))).map(name);
     return {
       width: vw, horizontalScroll: document.documentElement.scrollWidth > vw + 1,
       h1: document.querySelectorAll('h1').length, contrastFailures: contrast.slice(0, 20), contrastFailureCount: contrast.length,
       overflowing: overflow, imagesWithoutAlt: [...document.querySelectorAll('img:not([alt])')].length,
       unnamedControls: unnamed.slice(0, 10), unlabeledInputs: unlabeled.slice(0, 10),
       inlineStyled: document.querySelectorAll('[style]').length,
     };
   }
   ```

3. Score each criterion 1–5: hierarchy; alignment and grid; spacing rhythm; typography scale; colour use and
   contrast; component consistency; states; responsiveness; icon consistency; copy. 5 = nothing to fix,
   3 = consistent with small flaws, 1 = broken or off-system. A page showing two or more clichés of section
   4 that DESIGN.md did not choose loses a point.
4. **Pass bar:** at least 40 of 50, no criterion below 3, no blocker. Blockers: console error, horizontal
   scroll at 390, body text below 4.5:1, no visible focus, overlapping or cut-off content, a data view
   without empty or error state, raw translation keys or placeholder text, components or icons from outside
   the selection.
5. **Fix loop:** list findings (route, viewport, criterion, concrete detail, fix); fix at the highest level
   first (DESIGN.md and theme, then shared component, then page); re-shoot the affected routes; at most 2
   rounds. Report the scores, the screenshots and any open findings in the output the node's `outputSchema`
   asks for. When the route belongs to a feature, attach its final pictures (wide and narrow, each important
   state) to the feature (the `grow-implement-code` skill, section 5).

## 9. Writing

Words make the product easier to understand and use. Write from the user's side, in their words (manage
notifications, not webhook config), plainly rather than selling. Active voice: "Save changes", not
"Submit"; an action keeps its name through the flow (the "Publish" button produces a "Published" toast). Errors say what went
wrong and how to fix it, without apologising or vagueness. An empty screen invites the next action.
Conversational, sentence case, no filler, one job per element. In a multi-language project every string
goes through i18n; never hard-code UI text.
