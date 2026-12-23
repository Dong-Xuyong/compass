import assert from "node:assert/strict";
import model from "../js/model.js";

var emptyDoc = model.emptyDoc;
var merge = model.merge;
var mergeSpeakingPrompts = model.mergeSpeakingPrompts;
var createSpeakingPrompt = model.createSpeakingPrompt;
var updateSpeakingPrompt = model.updateSpeakingPrompt;
var retireSpeakingPrompt = model.retireSpeakingPrompt;
var restoreSpeakingPrompt = model.restoreSpeakingPrompt;
var pickTomorrowPrompt = model.pickTomorrowPrompt;
var speakingDeepLink = model.speakingDeepLink;
var promptFromSource = model.promptFromSource;
var suggestPrompts = model.suggestPrompts;
var streak = model.streak;
var compound = model.compound;
var formatMultiple = model.formatMultiple;
var countOn = model.countOn;
var latestByWeek = model.latestByWeek;
var weekMood = model.weekMood;
var goalSlots = model.goalSlots;
var isoUtc = model.isoUtc;
var isoLisbon = model.isoLisbon;

/* --- Baseline v1 contract preservation --- */
var empty = emptyDoc("2026-11-04T21:34:00Z");
assert.equal(empty.version, 1);
assert.equal(empty.updatedAt, "2026-11-04T21:34:00+00:00");
assert.deepEqual(empty.weekly, []);
assert.deepEqual(empty.wins, []);
assert.deepEqual(empty.better, []);
assert.deepEqual(empty.weeklyPick, []);
assert.deepEqual(empty.goalProgress, {});
assert.deepEqual(empty.speakingPrompts, []);
assert.equal(empty.pinnedPromptId, null);

/* --- Europe/Lisbon ISO timestamps (never Z, handles WET +00:00 and WEST +01:00) --- */
var winterTs = isoLisbon("2026-12-23T13:34:00Z");
assert.equal(winterTs, "2026-12-23T13:34:00+00:00");
assert.equal(winterTs.endsWith("Z"), false);

var summerTs = isoLisbon("2026-07-15T14:30:45Z");
assert.equal(summerTs, "2026-07-15T15:30:45+01:00");
assert.equal(summerTs.endsWith("Z"), false);

var summerRollover = isoLisbon("2026-07-15T23:30:00Z");
assert.equal(summerRollover, "2026-07-16T00:30:00+01:00");

/* --- Legacy v1 merge compatibility --- */
var remote = {
  version: 1,
  updatedAt: "2026-11-01T00:00:00+00:00",
  note: "keep me",
  weekly: [{
    week: "2026-W44",
    goals: [
      { id: "g1", goal: "Thesis", light: "yellow", note: "Chapter slipped" },
      { id: "g2", goal: "Train", light: "green" }
    ],
    advice: "Protect the morning.",
    mood: { mood: 3.5, energy: "4" },
    createdBy: "hiluluk"
  }],
  wins: [{ date: "2026-11-01", text: "Wrote", createdBy: "dong" }],
  better: [{ date: "2026-11-03", text: "Phone in the kitchen", createdBy: "dong" }],
  weeklyPick: [{ week: "2026-W44", text: "One deep block before mail.", createdBy: "hiluluk" }],
  goalProgress: { g1: 20, g2: 80 }
};

var local = {
  wins: [
    { date: "2026-11-01", text: "Wrote", createdBy: "dong" },
    { date: "2026-11-04", text: "Called home" }
  ],
  better: [
    { date: "2026-11-03", text: "Phone in the kitchen", createdBy: "dong" },
    { date: "2026-11-04", text: "Lights out at 23:00" }
  ],
  weekly: remote.weekly,
  weeklyPick: remote.weeklyPick,
  goalProgress: { g1: 40, g2: 80, g3: 10 }
};

var saved = merge(remote, local, { g1: true, g3: true });
assert.equal(saved.note, "keep me");
assert.equal(saved.wins.length, 2);
assert.equal(saved.wins[1].text, "Called home");
assert.equal(saved.wins[1].createdBy, "dong");
assert.equal(saved.better.length, 2);
assert.equal(saved.better[1].createdBy, "dong");
assert.equal(saved.weekly.length, 1);
assert.equal(saved.weekly[0].createdBy, "hiluluk");
assert.equal(saved.weekly[0].goals[0].note, "Chapter slipped");
assert.equal(saved.goalProgress.g1, 40);
assert.equal(saved.goalProgress.g2, 80);
assert.equal(saved.goalProgress.g3, 10);
assert.match(saved.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
assert.equal(saved.updatedAt.endsWith("Z"), false);

var again = merge(saved, local, { g1: true, g3: true });
assert.equal(again.wins.length, 2);
assert.equal(again.better.length, 2);

var kept = merge(remote, { goalProgress: { g1: 5 } }, {});
assert.equal(kept.goalProgress.g1, 20);

/* --- speakingPrompts CRUD --- */
assert.equal(createSpeakingPrompt({ prompt: "   " }), null);

var p1 = createSpeakingPrompt(
  {
    prompt: "  What is blocking my thesis this week?  ",
    context: "Goal G1 · 40%",
    goalId: "g1",
    category: "goal",
    tags: ["focus"]
  },
  "2026-12-23T10:00:00Z"
);
assert.match(p1.id, /^cmp_[a-z0-9]{6}$/);
assert.equal(p1.prompt, "What is blocking my thesis this week?");
assert.equal(p1.context, "Goal G1 · 40%");
assert.equal(p1.goalId, "g1");
assert.equal(p1.category, "goal");
assert.deepEqual(p1.tags, ["compass", "focus", "goal"]);
assert.equal(p1.active, true);
assert.equal(p1.createdAt, "2026-12-23T10:00:00+00:00");
assert.equal(p1.updatedAt, "2026-12-23T10:00:00+00:00");

// Preserve unknown keys on update & retire/restore
var p1WithExtra = Object.assign({}, p1, { lastPracticedAt: "2026-12-23T11:00:00+00:00", externalMeta: { rep: 3 } });
var p1Edited = updateSpeakingPrompt(
  p1WithExtra,
  { prompt: "What single 20-minute step moves my thesis forward today?", category: "week" },
  "2026-12-23T12:00:00Z"
);
assert.equal(p1Edited.id, p1.id);
assert.equal(p1Edited.createdAt, "2026-12-23T10:00:00+00:00");
assert.equal(p1Edited.updatedAt, "2026-12-23T12:00:00+00:00");
assert.equal(p1Edited.lastPracticedAt, "2026-12-23T11:00:00+00:00");
assert.deepEqual(p1Edited.externalMeta, { rep: 3 });

var p1Retired = retireSpeakingPrompt(p1Edited, "2026-12-23T13:00:00Z");
assert.equal(p1Retired.active, false);
assert.equal(p1Retired.updatedAt, "2026-12-23T13:00:00+00:00");
assert.equal(p1Retired.lastPracticedAt, "2026-12-23T11:00:00+00:00");

var p1Restored = restoreSpeakingPrompt(p1Retired, "2026-12-23T14:00:00Z");
assert.equal(p1Restored.active, true);
assert.equal(p1Restored.updatedAt, "2026-12-23T14:00:00+00:00");

/* --- speakingPrompts non-destructive merge --- */
var remotePrompts = [
  {
    id: "cmp_rem001",
    prompt: "Remote-only prompt",
    context: "",
    goalId: "",
    category: "custom",
    tags: ["compass"],
    active: true,
    createdAt: "2026-07-15T10:00:00+01:00",
    updatedAt: "2026-07-15T10:00:00+01:00",
    remoteOnlyKey: "keep-remote"
  },
  {
    id: "cmp_shd002",
    prompt: "Older shared version",
    context: "old",
    goalId: "g1",
    category: "goal",
    tags: ["compass", "goal"],
    active: true,
    createdAt: "2026-07-15T10:00:00+01:00",
    updatedAt: "2026-07-15T12:00:00+01:00",
    remoteExtra: 42
  },
  {
    id: "cmp_shd003",
    prompt: "Newer remote version wins",
    context: "remote won",
    goalId: "g2",
    category: "goal",
    tags: ["compass", "goal"],
    active: false,
    createdAt: "2026-07-15T10:00:00+01:00",
    updatedAt: "2026-07-15T15:00:00+01:00"
  }
];

var localPrompts = [
  {
    id: "cmp_shd002",
    prompt: "Newer local version wins",
    context: "new",
    goalId: "g1",
    category: "goal",
    tags: ["compass", "goal"],
    active: false, // retired locally!
    createdAt: "2026-07-15T10:00:00+01:00",
    updatedAt: "2026-07-15T13:30:00+01:00",
    localExtra: "local-tag"
  },
  {
    id: "cmp_shd003",
    prompt: "Stale local copy",
    context: "stale",
    goalId: "g2",
    category: "goal",
    tags: ["compass", "goal"],
    active: true,
    createdAt: "2026-07-15T10:00:00+01:00",
    updatedAt: "2026-07-15T13:00:00+00:00", // 14:00+01:00, older than 15:00+01:00!
    localOnlyKey: "preserved-even-when-remote-wins"
  },
  {
    id: "cmp_loc004",
    prompt: "Local-only new prompt",
    context: "Win",
    goalId: "",
    category: "win",
    tags: ["compass", "win"],
    active: true,
    createdAt: "2026-07-15T16:00:00+01:00",
    updatedAt: "2026-07-15T16:00:00+01:00"
  }
];

var mergedPrompts = mergeSpeakingPrompts(remotePrompts, localPrompts);
assert.equal(mergedPrompts.length, 4);
assert.deepEqual(
  mergedPrompts.map(function (x) { return x.id; }),
  ["cmp_rem001", "cmp_shd002", "cmp_shd003", "cmp_loc004"]
);
assert.equal(mergedPrompts[0].remoteOnlyKey, "keep-remote");
// cmp_shd002: local was newer (retired), remote unknown key preserved
assert.equal(mergedPrompts[1].prompt, "Newer local version wins");
assert.equal(mergedPrompts[1].active, false);
assert.equal(mergedPrompts[1].remoteExtra, 42);
assert.equal(mergedPrompts[1].localExtra, "local-tag");
// cmp_shd003: remote was newer (15:00+01:00 > 13:00+00:00), local unknown key preserved
assert.equal(mergedPrompts[2].prompt, "Newer remote version wins");
assert.equal(mergedPrompts[2].active, false);
assert.equal(mergedPrompts[2].localOnlyKey, "preserved-even-when-remote-wins");
// cmp_loc004: added from local
assert.equal(mergedPrompts[3].prompt, "Local-only new prompt");

/* --- Full doc merge with pinnedPromptId & unknown top-level keys --- */
var remoteDoc = Object.assign({}, remote, {
  speakingPrompts: remotePrompts,
  pinnedPromptId: "cmp_rem001",
  customTopLevel: { owner: "usopp" }
});
var mergedKeepPin = merge(
  remoteDoc,
  { speakingPrompts: localPrompts, pinnedPromptId: "cmp_loc004" },
  {}
);
assert.equal(mergedKeepPin.pinnedPromptId, "cmp_rem001");
assert.deepEqual(mergedKeepPin.customTopLevel, { owner: "usopp" });
assert.equal(mergedKeepPin.speakingPrompts.length, 4);

var mergedUpdatePin = merge(
  remoteDoc,
  { speakingPrompts: localPrompts, pinnedPromptId: "cmp_loc004" },
  { pinnedPromptId: true }
);
assert.equal(mergedUpdatePin.pinnedPromptId, "cmp_loc004");

var mergedClearPin = merge(
  remoteDoc,
  { speakingPrompts: localPrompts, pinnedPromptId: null },
  { pinnedPromptId: true }
);
assert.equal(mergedClearPin.pinnedPromptId, null);

/* --- pickTomorrowPrompt --- */
var pickPinned = pickTomorrowPrompt(mergedUpdatePin);
assert.equal(pickPinned.pinned, true);
assert.equal(pickPinned.prompt.id, "cmp_loc004");

// If pinnedPromptId points to a retired prompt, fall back to newest active prompt
var pickFallback = pickTomorrowPrompt({
  speakingPrompts: mergedPrompts,
  pinnedPromptId: "cmp_shd002"
});
assert.equal(pickFallback.pinned, false);
assert.equal(pickFallback.prompt.id, "cmp_loc004");

assert.equal(pickTomorrowPrompt({ speakingPrompts: [], pinnedPromptId: null }), null);

/* --- Auto-generating speaking prompts & suggestions --- */
var goalDraftRed = promptFromSource({
  kind: "goal",
  text: "Save the emergency fund",
  goalId: "g3",
  light: "red",
  percent: 10,
  note: "Not started"
});
assert.match(goalDraftRed.prompt, /blocking me/i);
assert.equal(goalDraftRed.goalId, "g3");
assert.equal(goalDraftRed.category, "goal");
assert.ok(goalDraftRed.tags.includes("compass"));

var winDraft = promptFromSource({ kind: "win", text: "Finished thesis intro", date: "2026-12-23" });
assert.match(winDraft.prompt, /Finished thesis intro/);
assert.equal(winDraft.category, "win");

var betterDraft = promptFromSource({ kind: "better", text: "Phone out of bedroom", date: "2026-12-23" });
assert.match(betterDraft.prompt, /compound/i);
assert.equal(betterDraft.category, "better");

var purposeQ = promptFromSource({
  kind: "purpose",
  text: "If I knew I couldn't fail, what would I like to do?",
  latestText: "Keep building Compass."
});
assert.equal(purposeQ.prompt, "If I knew I couldn't fail, what would I like to do?");
assert.match(purposeQ.context, /Keep building Compass/);

var suggestions = suggestPrompts(
  {
    goals: ["Ship the thesis", "Train four days a week", "Save the emergency fund"],
    vision: "Thesis submitted and training steady.",
    questions: [
      { id: "q1", text: "If I knew I couldn't fail, what would I like to do?", latest: { date: "2026-12-01", text: "Build useful tools." } }
    ]
  },
  {
    weekly: remote.weekly,
    weeklyPick: remote.weeklyPick,
    wins: saved.wins,
    better: saved.better,
    goalProgress: { g1: 40, g2: 80, g3: 10 },
    speakingPrompts: []
  }
);
assert.ok(suggestions.length >= 4);
// Red/yellow goals should appear before green goals
assert.equal(suggestions[0].goalId, "g1");

// Deduplication: if first suggestion is already active, it is omitted from suggestions
var queuedDoc = {
  weekly: remote.weekly,
  weeklyPick: remote.weeklyPick,
  wins: saved.wins,
  better: saved.better,
  goalProgress: { g1: 40, g2: 80, g3: 10 },
  speakingPrompts: [createSpeakingPrompt(suggestions[0], "2026-12-23T12:00:00Z")]
};
var deduped = suggestPrompts(
  {
    goals: ["Ship the thesis", "Train four days a week", "Save the emergency fund"],
    vision: "Thesis submitted and training steady.",
    questions: []
  },
  queuedDoc
);
assert.equal(
  deduped.some(function (s) { return s.prompt === suggestions[0].prompt; }),
  false
);

/* --- /audio-flashcards/ deep-link URL generation --- */
var deepLink = speakingDeepLink({
  id: "cmp_a7k9m2",
  prompt: "How is \"Ship the thesis\" progressing & what's next?"
});
assert.equal(
  deepLink,
  "/audio-flashcards/?source=compass&promptId=cmp_a7k9m2&prompt=How%20is%20%22Ship%20the%20thesis%22%20progressing%20%26%20what's%20next%3F"
);
assert.equal(speakingDeepLink(null), "/audio-flashcards/?source=compass");

/* --- Existing streak, week, goalSlots, compound, breathePhase tests --- */
assert.equal(streak(saved.better, "2026-11-04"), 2);
assert.equal(streak(saved.better, "2026-11-05"), 2);
assert.equal(streak([{ date: "2026-11-01", text: "a" }], "2026-11-04"), 0);
assert.equal(countOn(saved.wins, "2026-11-04"), 1);
assert.equal(countOn(saved.wins, "2026-11-02"), 0);

var week = latestByWeek([
  { week: "2026-W43", advice: "old" },
  { week: "2026-W44", advice: "first" },
  { week: "2026-W44", advice: "second" }
]);
assert.equal(week.advice, "second");
var mood = weekMood(remote.weekly[0]);
assert.equal(mood.mood, 3.5);
assert.equal(mood.energy, 4);
assert.equal(weekMood({ mood: {} }), null);

var slots = goalSlots(["Thesis", "Train", "Sleep"], { g1: 140, g2: "30" });
assert.deepEqual(slots.map(function (s) { return s.percent; }), [100, 30, 0]);
assert.equal(slots[0].id, "g1");
assert.equal(slots[2].label, "Sleep");

assert.ok(Math.abs(compound(365) - 37.78343433288728) < 1e-9);
assert.equal(formatMultiple(365), "37.8×");
assert.equal(formatMultiple(0), "1×");
assert.equal(model.breathePhase(0).name, "Inhale");
assert.equal(model.breathePhase(0).count, 4);
assert.equal(model.breathePhase(3999).count, 1);
assert.equal(model.breathePhase(4000).name, "Hold");
assert.equal(model.breathePhase(8000).name, "Exhale");
assert.equal(model.breathePhase(8000).open, false);
assert.equal(model.breathePhase(12000).name, "Hold");
assert.equal(model.breathePhase(16000).name, "Inhale");
assert.match(isoUtc(new Date("2026-11-04T00:00:00.000Z")), /\+00:00$/);

console.log("model ok");
