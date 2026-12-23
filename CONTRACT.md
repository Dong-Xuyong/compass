# Compass writer contract

The Compass page reads `purpose.md` and `journal.json` from the private repo `Dong-Xuyong/progress-sync`. It writes only `compass.json` in that same repo. Do not put the GitHub token in this repo. The token lives in the browser under `localStorage` key `dong-gh-sync`, shared with the other apps.

`progress-sync/compass.json` is strictly **single-writer** for Compass prompt curation: Compass writes it; downstream consumers (`daily-speaking-rep` and `/audio-flashcards/`) read `compass.json` read-only.

## compass.json

```json
{
  "version": 1,
  "updatedAt": "2026-11-04T21:34:00+00:00",
  "weekly": [
    {
      "week": "2026-W45",
      "goals": [
        { "id": "g1", "goal": "Ship the thesis", "light": "green", "note": "Draft is in" },
        { "id": "g2", "goal": "Train four days a week", "light": "yellow" },
        { "id": "g3", "goal": "Save the emergency fund", "light": "red", "note": "Not started" }
      ],
      "advice": "Protect the first hour.",
      "mood": { "mood": 3.4, "energy": 3.8 },
      "createdBy": "hiluluk"
    }
  ],
  "wins": [
    { "date": "2026-11-04", "text": "Called home", "createdBy": "dong" }
  ],
  "better": [
    { "date": "2026-11-04", "text": "Lights out at 23:00", "createdBy": "dong" }
  ],
  "weeklyPick": [
    { "week": "2026-W45", "text": "One deep block before mail.", "createdBy": "hiluluk" }
  ],
  "goalProgress": { "g1": 40, "g2": 10, "g3": 0 },
  "speakingPrompts": [
    {
      "id": "cmp_a7k9m2",
      "prompt": "How is \"Ship the thesis\" progressing (40%), and what needs to change to bring it to green?",
      "context": "Goal G1 · Ship the thesis · 40% · Draft is in",
      "goalId": "g1",
      "category": "goal",
      "tags": ["compass", "goal"],
      "active": true,
      "createdAt": "2026-11-04T21:34:00+00:00",
      "updatedAt": "2026-11-04T21:34:00+00:00"
    }
  ],
  "pinnedPromptId": "cmp_a7k9m2"
}
```

`version` is `1`.

`updatedAt` is the top-level ISO-8601 timestamp of the last write with explicit `Europe/Lisbon` offset (`+00:00` in WET or `+01:00` in WEST, never `Z`). Set it on every write.

`weekly` is append-only. One object is the Sunday check. `week` is an ISO week `GGGG-Www`. `goals` uses ids `g1`, `g2`, and `g3`, in the same order as the top 3 goals in `purpose.md`. `light` is `green`, `yellow`, or `red`. `note` is optional and is one line shown under that light. `advice` is the one line for the week. `mood` is optional and holds that week's average `mood` and `energy`. `createdBy` names the writer. Dr. Hiluluk's Sunday check uses a name other than `dong`.

`wins` is append-only. Each item is `{ "date", "text", "createdBy" }`. `date` is `YYYY-MM-DD`. The page adds at most 3 for the current day and sets `createdBy` to `dong`.

`better` is append-only, same item shape as `wins`. The page adds at most one for the current day, with `createdBy` `dong`.

`weeklyPick` is append-only. Each item is `{ "week", "text", "createdBy" }`. The page shows the latest week. It does not write picks.

`goalProgress` maps a goal id to an integer from 0 to 100. The page writes this when the slider moves. `g1`, `g2`, and `g3` are the top 3 goals from `purpose.md`, in order.

`speakingPrompts` (optional, additive) is an array of speaking questions curated for Daily Speaking (`daily-speaking-rep` and `/audio-flashcards/`). Each item has:
- `id`: `"cmp_<6 lowercase alphanumeric chars>"` (e.g. `"cmp_a7k9m2"`).
- `prompt`: the speaking question text.
- `context`: optional short background note (goal progress, weekly focus, win/reflection origin).
- `goalId`: optional goal id (`"g1"`, `"g2"`, `"g3"`, or `""`).
- `category`: `"goal"`, `"week"`, `"win"`, `"better"`, `"purpose"`, or `"custom"`.
- `tags`: string array always containing `"compass"` (plus optional category tag).
- `active`: boolean (`true` = eligible for Daily Speaking; `false` = retired). Prompts are retired with `active: false` and **never hard-deleted**.
- `createdAt`: `Europe/Lisbon` ISO-8601 timestamp with explicit numeric offset (`+00:00` or `+01:00`, never `Z`).
- `updatedAt`: `Europe/Lisbon` ISO-8601 timestamp with explicit numeric offset (`+00:00` or `+01:00`, never `Z`), updated on every edit or active/retired toggle.

`pinnedPromptId` (optional, additive) is a string prompt `id` or `null`. When set to an active prompt's `id`, it forces that Compass prompt to be picked for tomorrow's Daily Speaking rep. Retiring the currently pinned prompt clears `pinnedPromptId` to `null`.

### Daily Speaking deep link

Every speaking prompt card (and tomorrow's spotlight prompt) links directly to `/audio-flashcards/` so Dong can practice immediately:

```
/audio-flashcards/?source=compass&promptId=<id>&prompt=<encodedPrompt>
```

A missing file is created as:

```json
{
  "version": 1,
  "updatedAt": "<Europe/Lisbon ISO-8601 with +00:00 or +01:00>",
  "weekly": [],
  "wins": [],
  "better": [],
  "weeklyPick": [],
  "goalProgress": {},
  "speakingPrompts": [],
  "pinnedPromptId": null
}
```

## Write rules

- Read the file, change it, then `PUT` with the `sha` from the `GET`. On `409`, `GET` again and retry once. Do not retry a second time.
- `wins`, `better`, `weekly`, and `weeklyPick` are append-only. Never delete an item you did not mean to remove. Keep items another writer added.
- `speakingPrompts` merges non-destructively: **union by `id`**, **newer `updatedAt` wins** (compared as instants, always formatted with `Europe/Lisbon` offset, never `Z`), **preserve unknown keys** on both prompt items and the top-level document, and **retire via `active: false`** (never hard-delete).
- `pinnedPromptId` is only overwritten on merge when changed locally (`dirty.pinnedPromptId`); otherwise the remote value is preserved.
- Every item the page appends to `wins` or `better` sets `createdBy` to `dong`. Leave another writer's `createdBy` as it is.
- Set top-level `updatedAt` (`Europe/Lisbon` offset, never `Z`) on every write.
- Keep every top-level key you are not editing.
- Repo: `Dong-Xuyong/progress-sync`. Path: `compass.json`.
- `PUT https://api.github.com/repos/Dong-Xuyong/progress-sync/contents/compass.json` with `Authorization: Bearer <token>`, `message` `Save compass progress` (or `Create compass.json` the first time), `content` as base64 of the full JSON, and `sha` when the file already exists.

## Files this page only reads

`purpose.md` holds the nine questions with latest and past answers, the values, the 1-year vision, and the top 3 goals. The page accepts headings (`Q1`, `Question 1`, or the question sentence), a `Latest` line, and dated bullets. Sections it does not recognise are still shown.

`journal.json` is the journal contract. Mood and energy are integers 1–5 on `entries[YYYY-MM-DD].fields` (`mood`, `energy`, and `moodMeter` when mood is empty). Sleep is hours on `fields.sleep` (a number, an hours string, or `{ "bed", "wake" }` / `{ "hours" }`), with the same values also read from `days` and the top-level `sleep` map. A missing score stays missing.
