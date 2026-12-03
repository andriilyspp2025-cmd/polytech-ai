# DESIGN.md — Polytech AI

Design direction for the Polytech AI website. Read this before any UI work,
then apply `antislop/rules/antislop.md` + `antislop/skills/` as the filter.

Dial: ENERGY 1 / RHYTHM 2 / MOTION 1

## Identity
Polytech AI is a calm, trustworthy study companion for students of
НУ «Львівська політехніка» (НУЛП). It is an unofficial student project —
honest about that — so the design must feel credible and institutional,
never hyped. Think GOV.UK / university-portal restraint, not a SaaS landing.

## Personality
Quiet, precise, Ukrainian-first, zero hype. No exclamation marks, no emoji,
no "Unlock the power of…" copy. Sentences say what they mean.

## Palette (2 cores + 1 accent)
- Core 1 — paper: `#f7f6f2` (warm off-white, light) / `#0d1420` (ink navy-black, dark)
- Core 2 — navy (the one brand color): `#0b2e59` light / `#dbe6ff`-ish ink handled by text tokens
- Accent — navy itself (`#0b2e59` light / `#8fb0e8` dark) for focus rings and
  the send button. **Owner decision: no orange/amber accents** (removed by request).
- No gradients anywhere. Solid fills only.
- **Owner decision (overrides the antislop glass dose-cap R-10): glass surfaces
  are wanted** — header, composer, chips, AI bubbles and panels use translucent
  fills + backdrop blur (see `--glass`).
- Text: ink `#101828` on paper (light) / `#e8ecf5` on `#0d1420` (dark);
  muted must stay ≥ 4.5:1 contrast.

## Typography
- Display/wordmark/headings: **e-Ukraine Head** 500/700 (the official Ukrainian
  state display face from https://thedigital.gov.ua/fonts), self-hosted OTF in
  `website/frontend/public/fonts/` — no external font requests (GDPR), full Cyrillic.
- Body/UI: **e-Ukraine** (text cut) 300/400/500, same self-hosted setup.
- Scale: wordmark 40–56px, h1 32–40, h2 22, body 15–16, small 13.

## Layout & components
- One centered reading column (chat ≤ 760px shell, inner content column 660px,
  prose ≤ 720px). Whitespace is structure. In chat, the greeting block, message
  list and composer all sit on the SAME 660px axis (left-aligned greeting) so the
  input never appears offset from the text.
- Radius scale, applied deliberately: 4px (small controls), 10px (panels), 999px
  (ONLY the chat input pill and primary CTA — one generous radius is intentional,
  not a default).
- Surfaces: flat, hairline 1px borders (`#e5e2da` light / `#223050` dark).
  Exactly ONE elevated element per screen may carry a soft shadow: the chat composer.
- Header: solid (no blur), hairline bottom border, wordmark left, minimal nav right.
- Chat: user bubble = solid navy, white text, right; AI bubble = flat panel fill,
  hairline border, left. Sources collapsed in `<details>`. Typing = three small dots.
- Motion (MOTION 1): hover/focus transitions and the typing dots only.
  `@media (prefers-reduced-motion: reduce)` disables all animation.

## Accessibility & resilience (hard requirements)
- Visible focus ring (accent) on every control; full keyboard operation
  (Enter sends, Shift+Enter newline in chat).
- Works in light AND dark (OS-driven), every breakpoint ≥ 320px, empty/loading/error states.
- Every control does something real; no decorative buttons, no fake stats,
  no placeholder disguised as final.

## Copy voice
Short, factual, Ukrainian-first. Example greeting: «Вітаю! Я Polytech AI —
помічник студентів НУЛП. Запитуйте про навчання…» — no emoji, no hype words.
