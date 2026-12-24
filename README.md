# Compass

Weekly focus, top 3 goals, Daily Speaking prompt queue, evening reflection (wins + 1% better), mood/sleep tracking, and purpose.

Live: https://dong-xuyong.github.io/compass/

No build step. `index.html` loads `dong-ui` (`theme.css`, `theme.js`, `gh-sync.js`) and `js/purpose.js`, `js/journal.js`, `js/model.js`, then `js/app.js`.

The page reads `purpose.md` and `journal.json` from the private repo `Dong-Xuyong/progress-sync`, and writes `compass.json` there. The GitHub token stays in this browser under `dong-gh-sync`. Without a token, or while offline, every tab keeps working locally and syncs non-destructively once connected.

## Contract

`CONTRACT.md` is the writer spec. `compass.json` preserves all v1 keys (`version`, `updatedAt`, `weekly`, `wins`, `better`, `weeklyPick`, `goalProgress`, plus unknown keys) and adds optional `speakingPrompts[]` and `pinnedPromptId`:

- `updatedAt`, `speakingPrompts[].createdAt`, and `speakingPrompts[].updatedAt` use explicit `Europe/Lisbon` ISO-8601 offsets (`+00:00` or `+01:00`, never `Z`).
- `speakingPrompts` merges by `id` (union by `id`, newer `updatedAt` wins, unknown keys preserved, retired with `active: false` — never hard-deleted).
- `pinnedPromptId` selects which active Compass prompt is featured for tomorrow's Daily Speaking rep.
- Every prompt card deep-links to `/audio-flashcards/?source=compass&promptId=<id>&prompt=<encodedPrompt>`.

## Tabs

1. **Focus** (`#focus` / `#week`): Daily Speaking spotlight card, latest Sunday check (goal traffic lights, notes, advice, weekly mood), Weekly Pick, and Top 3 Goals with progress sliders — each with one-tap **+ Speaking**.
2. **Speaking** (`#speaking`): Dedicated Daily Speaking Queue — Tomorrow's Pick hero with **Practice in Speaking →**, smart suggestions from goals/week/wins/1% better, custom prompt composer, inline editing, Pin for tomorrow, and Retired archive with Restore.
3. **Reflect** (`#reflect` / `#wins` / `#better`): Today's Wins (up to 3 tonight, low-mood days highlighted) and 1% Better (daily habit, streak, `1.01ⁿ` compounding curve) — each with one-tap **+ Speaking**.
4. **Mood** (`#mood`): 30-day Mood, Energy, and Sleep chart with summary averages, collapsible data table, and the two-minute Feeling Low reset tools (Box breathing 4-4-4-4, Walk timer, Reframe).
5. **Purpose** (`#purpose`): Values, 1-year vision, the nine Purpose questions (latest answer + collapsible history + one-tap **+ Speaking**), and any extra sections in `purpose.md`.

## Tests

```bash
node tests/purpose.test.mjs
node tests/journal.test.mjs
node tests/model.test.mjs
node tests/topbar.test.mjs
```
