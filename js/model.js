/* compass.json shape, append-only merge, speakingPrompts merge, streaks, and the 1.01^n curve.
   Writers GET the file, change it, then PUT with the sha. On 409 they GET
   again and retry once. Wins, better, weekly, and weeklyPick only grow.
   speakingPrompts merges by id (newer updatedAt wins, never hard-deleted). */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.CompassModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var LIGHTS = { green: true, yellow: true, red: true };
  var GOAL_IDS = ["g1", "g2", "g3"];
  var PROMPT_CATEGORIES = {
    goal: true,
    week: true,
    win: true,
    better: true,
    purpose: true,
    custom: true
  };
  var ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

  function isRecord(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function isoUtc(date) {
    var d = date instanceof Date ? date : new Date();
    return d.toISOString().replace(/\.\d{3}Z$/, "+00:00");
  }

  function isoLisbon(date) {
    var d = date instanceof Date ? date : (date != null ? new Date(date) : new Date());
    if (!Number.isFinite(d.getTime())) d = new Date();
    try {
      var fmt = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Lisbon",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
      });
      var parts = {};
      fmt.formatToParts(d).forEach(function (part) {
        if (part.type !== "literal") parts[part.type] = part.value;
      });
      var hour = parts.hour === "24" ? "00" : parts.hour;
      var wallAsUtcMs = Date.UTC(
        Number(parts.year),
        Number(parts.month) - 1,
        Number(parts.day),
        Number(hour),
        Number(parts.minute),
        Number(parts.second)
      );
      var instantSecMs = Math.floor(d.getTime() / 1000) * 1000;
      var offsetMin = Math.round((wallAsUtcMs - instantSecMs) / 60000);
      var sign = offsetMin >= 0 ? "+" : "-";
      var absMin = Math.abs(offsetMin);
      return (
        parts.year + "-" + parts.month + "-" + parts.day +
        "T" + hour + ":" + parts.minute + ":" + parts.second +
        sign + pad2(Math.floor(absMin / 60)) + ":" + pad2(absMin % 60)
      );
    } catch (e) {
      return isoUtc(d);
    }
  }

  function dayKey(date) {
    var d = date instanceof Date ? date : new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function shiftDay(key, delta) {
    var date = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)) + delta));
    return date.getUTCFullYear() + "-" + pad2(date.getUTCMonth() + 1) + "-" + pad2(date.getUTCDate());
  }

  function isoWeekKey(year, monthIndex, day) {
    var utc = new Date(Date.UTC(year, monthIndex, day));
    var weekday = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
    var isoYear = utc.getUTCFullYear();
    var dayOffset = Math.round((utc.getTime() - Date.UTC(isoYear, 0, 1)) / 86400000);
    return isoYear + "-W" + pad2(Math.floor(dayOffset / 7) + 1);
  }

  function weekKey(date) {
    var d = date instanceof Date ? date : new Date();
    return isoWeekKey(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function emptyDoc(now) {
    return {
      version: 1,
      updatedAt: isoLisbon(now ? new Date(now) : new Date()),
      weekly: [],
      wins: [],
      better: [],
      weeklyPick: [],
      goalProgress: {},
      speakingPrompts: [],
      pinnedPromptId: null
    };
  }

  function clampProgress(value) {
    var n = typeof value === "string" && value.trim() ? Number(value) : value;
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    if (n < 0) n = 0;
    if (n > 100) n = 100;
    return Math.round(n);
  }

  function copyItem(item) {
    return JSON.parse(JSON.stringify(item));
  }

  function asArray(value) {
    return Array.isArray(value) ? value : [];
  }

  function textKey(item) {
    if (!isRecord(item)) return "";
    return String(item.date || item.week || "") + "\u0000" + String(item.text || "").trim();
  }

  function weeklyKey(item) {
    if (!isRecord(item)) return "";
    return JSON.stringify({
      week: item.week || "",
      advice: item.advice || "",
      goals: item.goals || [],
      mood: item.mood || null
    });
  }

  function union(remoteArr, localArr, keyFn) {
    var seen = {};
    var out = [];
    function push(item, fromApp) {
      if (!isRecord(item)) return;
      var copy = copyItem(item);
      if (fromApp && !copy.createdBy) copy.createdBy = "dong";
      var key = keyFn(copy);
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push(copy);
    }
    asArray(remoteArr).forEach(function (item) { push(item, false); });
    asArray(localArr).forEach(function (item) { push(item, true); });
    return out;
  }

  function mergeProgress(remote, local, dirty) {
    var out = {};
    var source = isRecord(remote) ? remote : {};
    Object.keys(source).forEach(function (id) {
      var n = clampProgress(source[id]);
      if (n != null) out[id] = n;
    });
    var mine = isRecord(local) ? local : {};
    Object.keys(mine).forEach(function (id) {
      if (dirty && !dirty[id] && id in out) return;
      var n = clampProgress(mine[id]);
      if (n == null) return;
      if (!dirty || dirty[id]) out[id] = n;
    });
    return out;
  }

  function makePromptId(rand) {
    var rng = typeof rand === "function" ? rand : Math.random;
    var out = "cmp_";
    var i;
    for (i = 0; i < 6; i++) {
      var idx = Math.floor(rng() * ID_ALPHABET.length);
      if (idx < 0) idx = 0;
      if (idx >= ID_ALPHABET.length) idx = ID_ALPHABET.length - 1;
      out += ID_ALPHABET.charAt(idx);
    }
    return out;
  }

  function normalizeCategory(value) {
    var key = String(value || "").trim().toLowerCase();
    return PROMPT_CATEGORIES[key] ? key : "custom";
  }

  function normalizeTags(tags, category) {
    var out = ["compass"];
    var seen = { compass: true };
    asArray(tags).forEach(function (tag) {
      var clean = String(tag || "").trim().toLowerCase();
      if (!clean || seen[clean]) return;
      seen[clean] = true;
      out.push(clean);
    });
    if (category && category !== "custom" && !seen[category]) {
      seen[category] = true;
      out.push(category);
    }
    return out;
  }

  function createSpeakingPrompt(input, now) {
    if (!isRecord(input)) return null;
    var promptText = String(input.prompt || "").trim();
    if (!promptText) return null;
    var ts = isoLisbon(now ? new Date(now) : new Date());
    var category = normalizeCategory(input.category);
    var id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : makePromptId();
    var goalId = typeof input.goalId === "string" ? input.goalId.trim() : "";
    return {
      id: id,
      prompt: promptText,
      context: typeof input.context === "string" ? input.context.trim() : "",
      goalId: goalId,
      category: category,
      tags: normalizeTags(input.tags, category),
      active: input.active !== false,
      createdAt: typeof input.createdAt === "string" && input.createdAt.trim() ? input.createdAt.trim() : ts,
      updatedAt: typeof input.updatedAt === "string" && input.updatedAt.trim() ? input.updatedAt.trim() : ts
    };
  }

  function updateSpeakingPrompt(existing, patch, now) {
    if (!isRecord(existing) || !existing.id) return null;
    var next = copyItem(existing);
    var p = isRecord(patch) ? patch : {};
    if ("prompt" in p) {
      var cleanPrompt = String(p.prompt || "").trim();
      if (!cleanPrompt) return null;
      next.prompt = cleanPrompt;
    }
    if ("context" in p) next.context = typeof p.context === "string" ? p.context.trim() : "";
    if ("goalId" in p) next.goalId = typeof p.goalId === "string" ? p.goalId.trim() : "";
    if ("category" in p) next.category = normalizeCategory(p.category);
    if ("tags" in p) next.tags = normalizeTags(p.tags, next.category);
    else if (!Array.isArray(next.tags) || next.tags.indexOf("compass") < 0) {
      next.tags = normalizeTags(next.tags, next.category);
    }
    if ("active" in p) next.active = p.active !== false;
    var ts = isoLisbon(now ? new Date(now) : new Date());
    if (!next.createdAt) next.createdAt = ts;
    next.updatedAt = ts;
    return next;
  }

  function retireSpeakingPrompt(existing, now) {
    return updateSpeakingPrompt(existing, { active: false }, now);
  }

  function restoreSpeakingPrompt(existing, now) {
    return updateSpeakingPrompt(existing, { active: true }, now);
  }

  function isNewerOrEqual(aIso, bIso) {
    var aMs = typeof aIso === "string" ? Date.parse(aIso) : NaN;
    var bMs = typeof bIso === "string" ? Date.parse(bIso) : NaN;
    if (Number.isFinite(aMs) && Number.isFinite(bMs)) return aMs >= bMs;
    if (Number.isFinite(aMs)) return true;
    if (Number.isFinite(bMs)) return false;
    return String(aIso || "") >= String(bIso || "");
  }

  function mergeSpeakingPrompts(remoteArr, localArr) {
    var byId = {};
    var order = [];
    function ingest(item, isLocal) {
      if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()) return;
      var id = item.id.trim();
      var copy = copyItem(item);
      copy.id = id;
      if (!(id in byId)) {
        byId[id] = copy;
        order.push(id);
        return;
      }
      var current = byId[id];
      var incomingWins = isLocal
        ? isNewerOrEqual(copy.updatedAt, current.updatedAt)
        : !isNewerOrEqual(current.updatedAt, copy.updatedAt);
      if (incomingWins) {
        byId[id] = Object.assign(copyItem(current), copy);
      } else {
        byId[id] = Object.assign(copy, copyItem(current));
      }
    }
    asArray(remoteArr).forEach(function (item) { ingest(item, false); });
    asArray(localArr).forEach(function (item) { ingest(item, true); });
    return order.map(function (id) { return byId[id]; });
  }

  function merge(remote, local, dirty) {
    var base = isRecord(remote) ? copyItem(remote) : emptyDoc();
    if (!isRecord(remote)) {
      base.weekly = [];
      base.wins = [];
      base.better = [];
      base.weeklyPick = [];
      base.goalProgress = {};
      base.speakingPrompts = [];
      base.pinnedPromptId = null;
    }
    var mine = isRecord(local) ? local : {};
    var flags = isRecord(dirty) ? dirty : {};
    base.version = typeof base.version === "number" ? base.version : 1;
    base.wins = union(base.wins, mine.wins, textKey);
    base.better = union(base.better, mine.better, textKey);
    base.weekly = union(base.weekly, mine.weekly, weeklyKey);
    base.weeklyPick = union(base.weeklyPick, mine.weeklyPick, textKey);
    base.goalProgress = mergeProgress(base.goalProgress, mine.goalProgress, flags);
    base.speakingPrompts = mergeSpeakingPrompts(base.speakingPrompts, mine.speakingPrompts);
    if (flags.pinnedPromptId) {
      base.pinnedPromptId = typeof mine.pinnedPromptId === "string" && mine.pinnedPromptId.trim()
        ? mine.pinnedPromptId.trim()
        : null;
    } else if (!("pinnedPromptId" in base)) {
      base.pinnedPromptId = typeof mine.pinnedPromptId === "string" && mine.pinnedPromptId.trim()
        ? mine.pinnedPromptId.trim()
        : null;
    }
    base.updatedAt = isoLisbon(new Date());
    return base;
  }

  function sortPrompts(list, pinnedPromptId) {
    return asArray(list).slice().sort(function (a, b) {
      var aPin = pinnedPromptId && a && a.id === pinnedPromptId ? 1 : 0;
      var bPin = pinnedPromptId && b && b.id === pinnedPromptId ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      var aMs = a && a.updatedAt ? Date.parse(a.updatedAt) : 0;
      var bMs = b && b.updatedAt ? Date.parse(b.updatedAt) : 0;
      if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) return bMs - aMs;
      return String(b && b.updatedAt || "").localeCompare(String(a && a.updatedAt || ""));
    });
  }

  function pickTomorrowPrompt(doc) {
    if (!isRecord(doc)) return null;
    var active = asArray(doc.speakingPrompts).filter(function (item) {
      return isRecord(item) && item.active !== false && String(item.prompt || "").trim();
    });
    if (!active.length) return null;
    var pinId = typeof doc.pinnedPromptId === "string" && doc.pinnedPromptId.trim() ? doc.pinnedPromptId.trim() : null;
    if (pinId) {
      var found = active.find(function (item) { return item.id === pinId; });
      if (found) return { prompt: found, pinned: true };
    }
    var ordered = sortPrompts(active, null);
    return { prompt: ordered[0], pinned: false };
  }

  function speakingDeepLink(item) {
    if (!isRecord(item) || !String(item.prompt || "").trim()) {
      return "/audio-flashcards/?source=compass";
    }
    var params = [
      "source=compass",
      "promptId=" + encodeURIComponent(String(item.id || "")),
      "prompt=" + encodeURIComponent(String(item.prompt).trim())
    ];
    return "/audio-flashcards/?" + params.join("&");
  }

  function normPromptKey(text) {
    return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function truncate(text, max) {
    var clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= max) return clean;
    return clean.slice(0, max - 1).trimEnd() + "…";
  }

  function promptFromSource(source) {
    if (!isRecord(source)) return null;
    var kind = normalizeCategory(source.kind || source.category);
    var clean = String(source.text || "").replace(/\s+/g, " ").trim();
    if (!clean) return null;
    var goalId = typeof source.goalId === "string" ? source.goalId.trim() : "";
    var prompt = "";
    var context = "";

    if (kind === "goal") {
      var light = normalizeLight(source.light);
      var pct = clampProgress(source.percent);
      if (light === "red" || (pct != null && pct < 25)) {
        prompt = "What is blocking me on \"" + clean + "\", and what single 20-minute move would break the inertia this week?";
      } else if (light === "yellow" || (pct != null && pct < 75)) {
        prompt = "How is \"" + clean + "\" progressing" + (pct != null ? " (" + pct + "%)" : "") + ", and what needs to change to bring it to green?";
      } else {
        prompt = "What is working well on \"" + clean + "\"" + (pct != null ? " (" + pct + "%)" : "") + ", and how do I carry it across the finish line?";
      }
      var bits = [];
      if (goalId) bits.push("Goal " + goalId.toUpperCase());
      bits.push(clean);
      if (pct != null) bits.push(pct + "%");
      if (source.note) bits.push(String(source.note).trim());
      context = bits.join(" · ");
    } else if (kind === "week") {
      prompt = "How will I put this week's focus into practice today: \"" + truncate(clean, 110) + "\"?";
      context = (source.week ? String(source.week) + " · " : "") + (source.label || "Weekly focus");
    } else if (kind === "win") {
      prompt = "Tell the story of this win — \"" + truncate(clean, 100) + "\" — what made it happen, and what can I repeat?";
      context = "Win" + (source.date ? " · " + source.date : "");
    } else if (kind === "better") {
      prompt = "How does this 1% shift — \"" + truncate(clean, 100) + "\" — compound over the next 30 days?";
      context = "1% Better" + (source.date ? " · " + source.date : "");
    } else if (kind === "purpose") {
      if (clean.charAt(clean.length - 1) === "?") {
        prompt = clean;
        context = source.latestText
          ? "Purpose · Latest: " + truncate(source.latestText, 90)
          : "Purpose question";
      } else {
        prompt = "Speaking from one year ahead, how did I make this vision real: \"" + truncate(clean, 110) + "\"?";
        context = "1-year vision";
      }
    } else {
      prompt = clean.charAt(clean.length - 1) === "?" ? clean : "What matters most right now about \"" + truncate(clean, 110) + "\"?";
      context = source.context ? String(source.context).trim() : "";
    }

    return {
      prompt: prompt,
      context: context,
      goalId: goalId,
      category: kind,
      tags: normalizeTags(["compass"], kind)
    };
  }

  function suggestPrompts(purpose, doc) {
    var existing = {};
    asArray(doc && doc.speakingPrompts).forEach(function (item) {
      if (isRecord(item) && item.active !== false && item.prompt) {
        existing[normPromptKey(item.prompt)] = true;
      }
    });
    var candidates = [];
    var seen = {};
    function pushDraft(draft, sourceLabel) {
      if (!draft || !draft.prompt) return;
      var key = normPromptKey(draft.prompt);
      if (!key || existing[key] || seen[key]) return;
      seen[key] = true;
      draft.sourceLabel = sourceLabel;
      candidates.push(draft);
    }

    var latestWeek = latestByWeek(doc && doc.weekly);
    var weekGoalsById = {};
    if (latestWeek && Array.isArray(latestWeek.goals)) {
      latestWeek.goals.forEach(function (g, idx) {
        var id = g && g.id ? g.id : GOAL_IDS[idx];
        if (id) weekGoalsById[id] = g;
      });
    }

    var purposeGoals = Array.isArray(purpose && purpose.goals) ? purpose.goals : [];
    var slots = goalSlots(purposeGoals, doc && doc.goalProgress);
    var lightRank = { red: 0, yellow: 1, "": 2, green: 3 };
    var goalCards = slots
      .map(function (slot, idx) {
        var wg = weekGoalsById[slot.id];
        var label = (wg && wg.goal) || purposeGoals[idx] || "";
        if (!label) return null;
        return {
          kind: "goal",
          text: label,
          goalId: slot.id,
          percent: slot.percent,
          light: wg ? normalizeLight(wg.light) : "",
          note: wg && wg.note ? String(wg.note) : ""
        };
      })
      .filter(Boolean)
      .sort(function (a, b) {
        return (lightRank[a.light] != null ? lightRank[a.light] : 2) - (lightRank[b.light] != null ? lightRank[b.light] : 2);
      });

    goalCards.forEach(function (item) {
      pushDraft(promptFromSource(item), item.goalId.toUpperCase() + " goal");
    });

    if (latestWeek && latestWeek.advice) {
      pushDraft(promptFromSource({
        kind: "week",
        text: latestWeek.advice,
        week: latestWeek.week,
        label: "Weekly advice"
      }), "Weekly advice");
    }

    var latestPick = latestByWeek(doc && doc.weeklyPick);
    if (latestPick && latestPick.text) {
      pushDraft(promptFromSource({
        kind: "week",
        text: latestPick.text,
        week: latestPick.week,
        label: "Weekly pick"
      }), "Weekly pick");
    }

    var wins = asArray(doc && doc.wins).filter(function (w) { return w && w.text; }).slice().sort(function (a, b) {
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    if (wins[0]) {
      pushDraft(promptFromSource({ kind: "win", text: wins[0].text, date: wins[0].date }), "Recent win");
    }

    var betters = asArray(doc && doc.better).filter(function (b) { return b && b.text; }).slice().sort(function (a, b) {
      return String(b.date || "").localeCompare(String(a.date || ""));
    });
    if (betters[0]) {
      pushDraft(promptFromSource({ kind: "better", text: betters[0].text, date: betters[0].date }), "1% Better");
    }

    if (purpose && purpose.vision) {
      pushDraft(promptFromSource({ kind: "purpose", text: purpose.vision }), "1-year vision");
    }

    var answeredQuestions = asArray(purpose && purpose.questions).filter(function (q) {
      return q && q.text && q.latest && q.latest.text;
    });
    if (answeredQuestions[0]) {
      pushDraft(promptFromSource({
        kind: "purpose",
        text: answeredQuestions[0].text,
        latestText: answeredQuestions[0].latest.text
      }), "Purpose");
    }

    return candidates.slice(0, 6);
  }

  function latestByWeek(list) {
    var best = null;
    asArray(list).forEach(function (item) {
      if (!isRecord(item) || !item.week) return;
      if (!best || String(item.week) > String(best.week)) best = item;
      else if (String(item.week) === String(best.week)) best = item;
    });
    return best;
  }

  function countOn(list, date) {
    var n = 0;
    asArray(list).forEach(function (item) {
      if (item && item.date === date && String(item.text || "").trim()) n++;
    });
    return n;
  }

  function distinctDays(list) {
    var seen = {};
    asArray(list).forEach(function (item) {
      if (item && item.date) seen[item.date] = true;
    });
    return Object.keys(seen).sort();
  }

  function streak(list, today) {
    var days = {};
    distinctDays(list).forEach(function (day) { days[day] = true; });
    var cursor = today;
    if (!days[cursor]) cursor = shiftDay(today, -1);
    if (!days[cursor]) return 0;
    var n = 0;
    while (days[cursor]) {
      n++;
      cursor = shiftDay(cursor, -1);
    }
    return n;
  }

  function compound(n) {
    var days = n < 0 ? 0 : n;
    return Math.pow(1.01, days);
  }

  function breathePhase(elapsedMs) {
    var cycle = 16000;
    var t = Math.max(0, Number(elapsedMs) || 0) % cycle;
    var index = Math.floor(t / 4000);
    var count = 4 - Math.floor((t - index * 4000) / 1000);
    if (count < 1) count = 1;
    return {
      index: index,
      name: ["Inhale", "Hold", "Exhale", "Hold"][index],
      count: count,
      open: index < 2
    };
  }

  function formatMultiple(n) {
    var value = compound(n);
    var rounded = Math.round(value * 10) / 10;
    return (rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)) + "×";
  }

  function goalSlots(purposeGoals, progress) {
    var labels = Array.isArray(purposeGoals) ? purposeGoals : [];
    var map = isRecord(progress) ? progress : {};
    return GOAL_IDS.map(function (id, index) {
      var pct = clampProgress(map[id]);
      return {
        id: id,
        label: labels[index] ? String(labels[index]) : "Goal " + (index + 1),
        percent: pct == null ? 0 : pct
      };
    });
  }

  function normalizeLight(value) {
    var light = String(value || "").toLowerCase();
    return LIGHTS[light] ? light : "";
  }

  function numberOrNull(value) {
    if (typeof value === "string" && value.trim()) value = Number(value);
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function weekMood(entry) {
    if (!isRecord(entry) || !isRecord(entry.mood)) return null;
    var mood = numberOrNull(entry.mood.mood);
    var energy = numberOrNull(entry.mood.energy);
    if (mood == null && energy == null) return null;
    return { mood: mood, energy: energy };
  }

  return {
    GOAL_IDS: GOAL_IDS,
    emptyDoc: emptyDoc,
    isoUtc: isoUtc,
    isoLisbon: isoLisbon,
    dayKey: dayKey,
    shiftDay: shiftDay,
    weekKey: weekKey,
    merge: merge,
    mergeSpeakingPrompts: mergeSpeakingPrompts,
    makePromptId: makePromptId,
    createSpeakingPrompt: createSpeakingPrompt,
    updateSpeakingPrompt: updateSpeakingPrompt,
    retireSpeakingPrompt: retireSpeakingPrompt,
    restoreSpeakingPrompt: restoreSpeakingPrompt,
    sortPrompts: sortPrompts,
    pickTomorrowPrompt: pickTomorrowPrompt,
    speakingDeepLink: speakingDeepLink,
    promptFromSource: promptFromSource,
    suggestPrompts: suggestPrompts,
    normPromptKey: normPromptKey,
    latestByWeek: latestByWeek,
    countOn: countOn,
    distinctDays: distinctDays,
    streak: streak,
    compound: compound,
    formatMultiple: formatMultiple,
    breathePhase: breathePhase,
    goalSlots: goalSlots,
    normalizeLight: normalizeLight,
    weekMood: weekMood,
    clampProgress: clampProgress
  };
});
