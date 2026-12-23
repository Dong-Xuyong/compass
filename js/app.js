/* Compass UI. Reads purpose.md and journal.json. Writes compass.json
   with GET-sha-PUT, one retry on 409/422, append-only arrays, and
   non-destructive speakingPrompts merge (union by id, newer updatedAt wins). */
(function () {
  "use strict";

  var TOKEN_KEY = "dong-gh-sync";
  var CACHE_KEY = "compass-cache-v1";
  var PENDING_KEY = "compass-pending-v1";
  var DEFAULT_REPO = "Dong-Xuyong/progress-sync";
  var API = "https://api.github.com/repos/";
  var TABS = ["focus", "speaking", "reflect", "mood", "purpose"];
  var HASH_ALIASES = { week: "focus", wins: "reflect", better: "reflect" };
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var CATEGORY_LABELS = {
    goal: "Goal",
    week: "Week",
    win: "Win",
    better: "1% Better",
    purpose: "Purpose",
    custom: "Custom"
  };
  var SVG_NS = "http://www.w3.org/2000/svg";

  var state = {
    purpose: CompassPurpose.empty(),
    journal: { entries: {} },
    doc: CompassModel.emptyDoc(),
    purposeMissing: false,
    journalMissing: false,
    message: "",
    bannerMessage: "",
    editingPromptId: null
  };

  var tail = Promise.resolve();
  var saveTimer = null;
  var toolTimer = null;
  var toastTimer = null;
  var booted = false;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function svgEl(name) {
    return document.createElementNS(SVG_NS, name);
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function prettyDay(key) {
    if (!key || key.length < 10) return key || "";
    return Number(key.slice(8, 10)) + " " + MONTHS[Number(key.slice(5, 7)) - 1];
  }

  function prettyWeek(key) {
    var match = /^(\d{4})-W(\d{2})$/.exec(key || "");
    if (!match) return key || "";
    return "Week " + Number(match[2]) + ", " + match[1];
  }

  function clock(ms) {
    var total = Math.ceil(ms / 1000);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ":" + pad2(s);
  }

  function formatNum(n) {
    var rounded = Math.round(n * 10) / 10;
    return rounded % 1 === 0 ? String(rounded) : rounded.toFixed(1);
  }

  function showToast(text) {
    var node = document.getElementById("toast");
    if (!node) return;
    node.textContent = text;
    node.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.hidden = true;
    }, 2400);
  }

  function readJson(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function emptyPending() {
    return {
      wins: [],
      better: [],
      progress: {},
      speakingPrompts: [],
      pinnedPromptId: null,
      pinnedDirty: false
    };
  }

  function readPending() {
    var pending = readJson(PENDING_KEY, null);
    if (!pending || typeof pending !== "object") return emptyPending();
    if (!Array.isArray(pending.wins)) pending.wins = [];
    if (!Array.isArray(pending.better)) pending.better = [];
    if (!pending.progress || typeof pending.progress !== "object") pending.progress = {};
    if (!Array.isArray(pending.speakingPrompts)) pending.speakingPrompts = [];
    if (typeof pending.pinnedDirty !== "boolean") pending.pinnedDirty = false;
    if (pending.pinnedPromptId === undefined) pending.pinnedPromptId = null;
    return pending;
  }

  function writePending(pending) {
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch (e) {}
  }

  function hasPending(pending) {
    return (
      pending.wins.length > 0 ||
      pending.better.length > 0 ||
      Object.keys(pending.progress).length > 0 ||
      pending.speakingPrompts.length > 0 ||
      pending.pinnedDirty
    );
  }

  function dirtyFlags(pending) {
    var dirty = {};
    Object.keys(pending.progress || {}).forEach(function (id) { dirty[id] = true; });
    if (pending.pinnedDirty) dirty.pinnedPromptId = true;
    return dirty;
  }

  function upsertPendingPrompt(pending, promptItem) {
    var list = pending.speakingPrompts || [];
    var idx = list.findIndex(function (x) { return x && x.id === promptItem.id; });
    var copy = JSON.parse(JSON.stringify(promptItem));
    if (idx >= 0) list[idx] = copy;
    else list.push(copy);
    pending.speakingPrompts = list;
  }

  function hasToken() {
    return !!readConfig();
  }

  function readConfig() {
    var cfg = readJson(TOKEN_KEY, null);
    if (!cfg || typeof cfg.token !== "string" || !cfg.token.trim()) return null;
    return {
      token: cfg.token.trim(),
      repo: typeof cfg.repo === "string" && cfg.repo.trim() ? cfg.repo.trim() : DEFAULT_REPO
    };
  }

  function ensureConfig() {
    var cfg = readConfig();
    if (cfg) return cfg;
    var token = window.prompt(
      "Paste a GitHub fine-grained token with Contents read/write on " +
        DEFAULT_REPO +
        " only.\nIt is saved in this browser for all your apps."
    );
    if (!token || !token.trim()) return null;
    cfg = { token: token.trim(), repo: DEFAULT_REPO };
    localStorage.setItem(TOKEN_KEY, JSON.stringify(cfg));
    return cfg;
  }

  function toBase64(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }

  function fromBase64(b64) {
    return decodeURIComponent(escape(atob(String(b64).replace(/\s/g, ""))));
  }

  function httpError(status, offline) {
    var err = new Error(offline ? "offline" : "GitHub " + status);
    err.status = status;
    err.offline = !!offline;
    return err;
  }

  function request(cfg, method, path, body) {
    return fetch(API + cfg.repo + "/contents/" + path, {
      method: method,
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + cfg.token,
        Accept: "application/vnd.github+json"
      },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      if (res.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        throw httpError(401, false);
      }
      if (res.status === 404 && method === "GET") return null;
      if (res.status === 409 || res.status === 422) throw httpError(res.status, false);
      if (!res.ok) throw httpError(res.status, false);
      return res.json();
    }, function () {
      throw httpError(0, true);
    });
  }

  function fileText(file) {
    if (!file) return null;
    if (typeof file.content === "string" && file.content.length) return fromBase64(file.content);
    return null;
  }

  function getText(cfg, path) {
    return request(cfg, "GET", path).then(function (file) {
      if (!file) return null;
      var inline = fileText(file);
      if (inline != null) return { sha: file.sha, text: inline };
      if (!file.sha) return null;
      return fetch(API + cfg.repo + "/contents/" + path, {
        headers: { Authorization: "Bearer " + cfg.token, Accept: "application/vnd.github.raw" }
      }).then(function (res) {
        if (!res.ok) throw httpError(res.status, false);
        return res.text().then(function (text) { return { sha: file.sha, text: text }; });
      });
    });
  }

  function getJson(cfg, path) {
    return getText(cfg, path).then(function (file) {
      if (!file) return null;
      return { sha: file.sha, data: JSON.parse(file.text) };
    });
  }

  function putJson(cfg, path, doc, sha, message) {
    var body = {
      message: message,
      content: toBase64(JSON.stringify(doc, null, 2) + "\n")
    };
    if (sha) body.sha = sha;
    return request(cfg, "PUT", path, body);
  }

  function exclusive(fn) {
    var run = tail.then(fn, fn);
    tail = run.then(function () { return null; }, function () { return null; });
    return run;
  }

  function setStatus(message, showBanner) {
    state.message = message || "";
    state.bannerMessage = showBanner ? state.message : "";
    var node = document.getElementById("sync-label");
    if (node) node.textContent = state.message;
    var banner = document.getElementById("sync-banner");
    if (banner) {
      banner.textContent = state.bannerMessage;
      banner.hidden = !state.bannerMessage;
    }
    var button = document.getElementById("btn-connect");
    if (button) button.textContent = hasToken() ? "Sync" : "Connect";
  }

  function writeCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        purpose: state.purpose,
        journal: state.journal,
        doc: state.doc,
        purposeMissing: state.purposeMissing,
        journalMissing: state.journalMissing
      }));
    } catch (e) {}
  }

  function bootFromCache() {
    var cache = readJson(CACHE_KEY, null);
    if (cache && typeof cache === "object") {
      state.purpose = cache.purpose || CompassPurpose.empty();
      state.journal = cache.journal || { entries: {} };
      state.doc = cache.doc || CompassModel.emptyDoc();
      state.purposeMissing = !!cache.purposeMissing;
      state.journalMissing = !!cache.journalMissing;
    }
    if (!Array.isArray(state.doc.speakingPrompts)) state.doc.speakingPrompts = [];
    if (state.doc.pinnedPromptId === undefined) state.doc.pinnedPromptId = null;

    var pending = readPending();
    if (hasPending(pending)) {
      state.doc = CompassModel.merge(state.doc, {
        wins: (state.doc.wins || []).concat(pending.wins),
        better: (state.doc.better || []).concat(pending.better),
        weekly: state.doc.weekly || [],
        weeklyPick: state.doc.weeklyPick || [],
        goalProgress: Object.assign({}, state.doc.goalProgress, pending.progress),
        speakingPrompts: CompassModel.mergeSpeakingPrompts(state.doc.speakingPrompts, pending.speakingPrompts),
        pinnedPromptId: pending.pinnedDirty ? pending.pinnedPromptId : state.doc.pinnedPromptId
      }, dirtyFlags(pending));
    }
  }

  function snapshot(pending) {
    var base = state.doc || CompassModel.emptyDoc();
    return {
      wins: (base.wins || []).concat(pending.wins || []),
      better: (base.better || []).concat(pending.better || []),
      weekly: base.weekly || [],
      weeklyPick: base.weeklyPick || [],
      goalProgress: Object.assign({}, base.goalProgress, pending.progress || {}),
      speakingPrompts: CompassModel.mergeSpeakingPrompts(base.speakingPrompts, pending.speakingPrompts || []),
      pinnedPromptId: pending.pinnedDirty ? pending.pinnedPromptId : base.pinnedPromptId
    };
  }

  function sameItem(a, b) {
    return !!a && !!b && a.date === b.date && a.text === b.text;
  }

  function dropSaved(list, saved) {
    return (list || []).filter(function (item) {
      return !(saved || []).some(function (old) { return sameItem(old, item); });
    });
  }

  function dropSavedPrompts(list, saved) {
    return (list || []).filter(function (item) {
      return !(saved || []).some(function (old) {
        return !!old && !!item && old.id === item.id && old.updatedAt === item.updatedAt;
      });
    });
  }

  function subtractPending(saved) {
    var current = readPending();
    current.wins = dropSaved(current.wins, saved.wins);
    current.better = dropSaved(current.better, saved.better);
    Object.keys(saved.progress || {}).forEach(function (id) {
      if (current.progress[id] === saved.progress[id]) delete current.progress[id];
    });
    current.speakingPrompts = dropSavedPrompts(current.speakingPrompts, saved.speakingPrompts);
    if (saved.pinnedDirty && current.pinnedDirty && current.pinnedPromptId === saved.pinnedPromptId) {
      current.pinnedDirty = false;
    }
    writePending(current);
    return current;
  }

  function saveInner(cfg) {
    var pending = readPending();
    if (!hasPending(pending)) return Promise.resolve();
    return getJson(cfg, "compass.json").then(function (remote) {
      var merged = CompassModel.merge(remote && remote.data, snapshot(pending), dirtyFlags(pending));
      return putJson(cfg, "compass.json", merged, remote && remote.sha, "Save compass progress").then(function () {
        return merged;
      }, function (err) {
        if (err.status !== 409 && err.status !== 422) throw err;
        return getJson(cfg, "compass.json").then(function (fresh) {
          var again = readPending();
          var merged2 = CompassModel.merge(fresh && fresh.data, snapshot(again), dirtyFlags(again));
          return putJson(cfg, "compass.json", merged2, fresh && fresh.sha, "Save compass progress").then(function () {
            pending = again;
            return merged2;
          });
        });
      });
    }).then(function (merged) {
      var left = subtractPending(pending);
      state.doc = merged;
      if (hasPending(left)) {
        state.doc = CompassModel.merge(merged, {
          wins: left.wins,
          better: left.better,
          weekly: merged.weekly,
          weeklyPick: merged.weeklyPick,
          goalProgress: left.progress,
          speakingPrompts: left.speakingPrompts,
          pinnedPromptId: left.pinnedDirty ? left.pinnedPromptId : merged.pinnedPromptId
        }, dirtyFlags(left));
      }
      writeCache();
      setStatus(hasPending(left) ? "Saving…" : "Saved", false);
      render();
    });
  }

  function saveSoon() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      saveNow();
    }, 500);
  }

  function saveNow() {
    var cfg = readConfig();
    if (!cfg) {
      setStatus("Saved locally. Connect GitHub to sync.", false);
      return Promise.resolve();
    }
    return exclusive(function () {
      return saveInner(cfg).catch(function (err) {
        if (err && err.status === 401) setStatus("GitHub token rejected. Connect again.", true);
        else if (err && err.offline) setStatus("Saved on this device. Will sync when back online.", true);
        else setStatus("Could not sync right now. Kept safely on this device.", true);
        render();
      });
    });
  }

  function createIfMissing(cfg, file) {
    if (file) return Promise.resolve(file);
    var created = CompassModel.emptyDoc();
    return putJson(cfg, "compass.json", created, null, "Create compass.json").then(function () {
      return getJson(cfg, "compass.json");
    }, function (err) {
      if (err.status !== 409 && err.status !== 422) throw err;
      return getJson(cfg, "compass.json");
    }).then(function (fresh) {
      setStatus("Created compass.json", false);
      return fresh || { sha: null, data: created };
    });
  }

  function loadAll() {
    var cfg = readConfig();
    if (!cfg) {
      setStatus("Local mode", false);
      render();
      return Promise.resolve();
    }
    setStatus("Syncing…", false);
    return exclusive(function () {
      return Promise.all([
        getText(cfg, "purpose.md"),
        getJson(cfg, "journal.json"),
        getJson(cfg, "compass.json")
      ]).then(function (parts) {
        state.purposeMissing = !parts[0];
        state.journalMissing = !parts[1];
        state.purpose = parts[0] ? CompassPurpose.parse(parts[0].text) : CompassPurpose.empty();
        state.journal = parts[1] ? parts[1].data : { entries: {} };
        return createIfMissing(cfg, parts[2]);
      }).then(function (compassFile) {
        state.doc = compassFile && compassFile.data ? compassFile.data : CompassModel.emptyDoc();
        if (!Array.isArray(state.doc.speakingPrompts)) state.doc.speakingPrompts = [];
        if (state.doc.pinnedPromptId === undefined) state.doc.pinnedPromptId = null;
        var pending = readPending();
        if (hasPending(pending)) return saveInner(cfg);
        writeCache();
        setStatus("Up to date", false);
        render();
      });
    }).catch(function (err) {
      if (err && err.status === 401) setStatus("GitHub token rejected. Connect again.", true);
      else if (err && err.offline) {
        setStatus(
          readJson(CACHE_KEY, null)
            ? "Offline — showing your saved copy."
            : "Offline — nothing cached on this device yet.",
          true
        );
      } else setStatus("GitHub could not be reached. Try again.", true);
      render();
    });
  }

  function todayKey() {
    return CompassModel.dayKey(new Date());
  }

  function goals() {
    return (state.purpose && state.purpose.goals) || [];
  }

  function goalLabel(goal, index) {
    if (goal && goal.goal) return String(goal.goal);
    var labels = goals();
    var map = { g1: 0, g2: 1, g3: 2 };
    var at = goal && goal.id && map[goal.id] != null ? map[goal.id] : index;
    return labels[at] || ("Goal " + (at + 1));
  }

  function activePrompts() {
    return ((state.doc && state.doc.speakingPrompts) || []).filter(function (item) {
      return item && item.active !== false && String(item.prompt || "").trim();
    });
  }

  function retiredPrompts() {
    return ((state.doc && state.doc.speakingPrompts) || []).filter(function (item) {
      return item && item.active === false && String(item.prompt || "").trim();
    });
  }

  function isPromptQueued(promptText) {
    var key = CompassModel.normPromptKey(promptText);
    if (!key) return false;
    return activePrompts().some(function (item) {
      return CompassModel.normPromptKey(item.prompt) === key;
    });
  }

  function addSpeakingPrompt(draft, opts) {
    var created = CompassModel.createSpeakingPrompt(draft);
    if (!created) return null;
    if (!Array.isArray(state.doc.speakingPrompts)) state.doc.speakingPrompts = [];
    state.doc.speakingPrompts.push(created);
    var pending = readPending();
    upsertPendingPrompt(pending, created);
    if (opts && opts.pin) {
      state.doc.pinnedPromptId = created.id;
      pending.pinnedPromptId = created.id;
      pending.pinnedDirty = true;
    }
    writePending(pending);
    writeCache();
    render();
    showToast(opts && opts.pin ? "Added & pinned for tomorrow" : "Added to Speaking Queue");
    if (hasToken()) {
      setStatus("Saving…", false);
      saveNow();
    }
    return created;
  }

  function saveEditedPrompt(id, patch) {
    var list = state.doc.speakingPrompts || [];
    var idx = list.findIndex(function (item) { return item && item.id === id; });
    if (idx < 0) return;
    var updated = CompassModel.updateSpeakingPrompt(list[idx], patch);
    if (!updated) return;
    list[idx] = updated;
    state.editingPromptId = null;
    var pending = readPending();
    upsertPendingPrompt(pending, updated);
    writePending(pending);
    writeCache();
    render();
    showToast("Question updated");
    if (hasToken()) {
      setStatus("Saving…", false);
      saveNow();
    }
  }

  function toggleRetirePrompt(id) {
    var list = state.doc.speakingPrompts || [];
    var idx = list.findIndex(function (item) { return item && item.id === id; });
    if (idx < 0) return;
    var wasActive = list[idx].active !== false;
    var updated = wasActive
      ? CompassModel.retireSpeakingPrompt(list[idx])
      : CompassModel.restoreSpeakingPrompt(list[idx]);
    list[idx] = updated;
    var pending = readPending();
    upsertPendingPrompt(pending, updated);
    if (wasActive && state.doc.pinnedPromptId === id) {
      state.doc.pinnedPromptId = null;
      pending.pinnedPromptId = null;
      pending.pinnedDirty = true;
    }
    if (state.editingPromptId === id) state.editingPromptId = null;
    writePending(pending);
    writeCache();
    render();
    showToast(wasActive ? "Question retired" : "Question restored to queue");
    if (hasToken()) {
      setStatus("Saving…", false);
      saveNow();
    }
  }

  function togglePinPrompt(id) {
    var nextPin = state.doc.pinnedPromptId === id ? null : id;
    state.doc.pinnedPromptId = nextPin;
    var pending = readPending();
    pending.pinnedPromptId = nextPin;
    pending.pinnedDirty = true;
    writePending(pending);
    writeCache();
    render();
    showToast(nextPin ? "Pinned for tomorrow's Speaking" : "Unpinned");
    if (hasToken()) {
      setStatus("Saving…", false);
      saveNow();
    }
  }

  function queueFromSource(source, opts) {
    var draft = CompassModel.promptFromSource(source);
    if (!draft) return;
    if (isPromptQueued(draft.prompt)) {
      showToast("Already in Speaking Queue");
      return;
    }
    addSpeakingPrompt(draft, opts);
  }

  function makeQueueButton(source) {
    var draft = CompassModel.promptFromSource(source);
    var already = draft && isPromptQueued(draft.prompt);
    var btn = el(
      "button",
      "ui-btn ui-btn-sm " + (already ? "ui-btn-subtle" : "ui-btn-ghost"),
      already ? "Queued ✓" : "+ Speaking"
    );
    btn.type = "button";
    btn.disabled = !!already;
    btn.setAttribute("aria-label", already ? "Already in Daily Speaking queue" : "Turn into a Daily Speaking question");
    btn.addEventListener("click", function () {
      queueFromSource(source);
    });
    return btn;
  }

  function makePracticeLink(promptItem, label) {
    var a = el("a", "ui-btn prompt-practice", label || "Practice in Speaking →");
    a.href = CompassModel.speakingDeepLink(promptItem);
    return a;
  }

  function buildSpotlightCard(inSpeakingTab) {
    var card = el("section", "ui-card speaking-hero");
    var pick = CompassModel.pickTomorrowPrompt(state.doc);
    var activeCount = activePrompts().length;
    var chips = el("div", "hero-chips");
    chips.appendChild(el("span", "ui-chip ui-chip--accent", "Daily Speaking"));

    if (pick && pick.prompt) {
      chips.appendChild(
        el(
          "span",
          "ui-chip " + (pick.pinned ? "ui-chip--green" : ""),
          pick.pinned ? "Pinned for tomorrow" : "Next in rotation"
        )
      );
      if (pick.prompt.category && CATEGORY_LABELS[pick.prompt.category]) {
        chips.appendChild(el("span", "ui-chip", CATEGORY_LABELS[pick.prompt.category]));
      }
      if (pick.prompt.goalId) {
        chips.appendChild(el("span", "ui-chip", pick.prompt.goalId.toUpperCase()));
      }
      if (!inSpeakingTab) {
        chips.appendChild(el("span", "ui-chip", activeCount + " active"));
      }
      card.appendChild(chips);
      card.appendChild(el("p", "hero-prompt", pick.prompt.prompt));
      if (pick.prompt.context) {
        card.appendChild(el("p", "hero-context", pick.prompt.context));
      }
      var actions = el("div", "hero-actions");
      actions.appendChild(makePracticeLink(pick.prompt, "Practice in Speaking →"));
      if (inSpeakingTab) {
        var pinBtn = el(
          "button",
          "ui-btn ui-btn-ghost",
          pick.pinned ? "Unpin" : "Pin for tomorrow"
        );
        pinBtn.type = "button";
        pinBtn.addEventListener("click", function () { togglePinPrompt(pick.prompt.id); });
        actions.appendChild(pinBtn);
      } else {
        var manage = el("a", "ui-btn ui-btn-ghost", "Manage Queue");
        manage.href = "#speaking";
        actions.appendChild(manage);
      }
      card.appendChild(actions);
      return card;
    }

    chips.appendChild(el("span", "ui-chip", "0 active"));
    card.appendChild(chips);
    card.appendChild(el("p", "hero-prompt", "No speaking question queued yet."));
    card.appendChild(
      el(
        "p",
        "hero-context",
        "Turn a goal, weekly focus, win, or 1% shift into a question for tomorrow's Daily Speaking rep."
      )
    );
    var emptyActions = el("div", "hero-actions");
    var suggestions = CompassModel.suggestPrompts(state.purpose, state.doc);
    if (suggestions.length) {
      var autoBtn = el("button", "ui-btn", "Add Top Suggestion");
      autoBtn.type = "button";
      autoBtn.addEventListener("click", function () {
        addSpeakingPrompt(suggestions[0], { pin: true });
      });
      emptyActions.appendChild(autoBtn);
    }
    if (!inSpeakingTab) {
      var openQueue = el("a", "ui-btn ui-btn-ghost", "Open Speaking Queue");
      openQueue.href = "#speaking";
      emptyActions.appendChild(openQueue);
    }
    card.appendChild(emptyActions);
    return card;
  }

  function renderFocus() {
    var root = document.getElementById("panel-focus");
    if (!root) return;
    if (document.activeElement && root.contains(document.activeElement) && document.activeElement.type === "range") {
      return;
    }
    clear(root);
    var stack = el("div", "stack");
    stack.appendChild(buildSpotlightCard(false));

    var grid = el("div", "grid-2");

    // Left: This Week (Sunday check lights + advice + weekly pick)
    var weekCard = el("section", "ui-card");
    var entry = CompassModel.latestByWeek(state.doc && state.doc.weekly);
    var weekHead = el("div", "card-head");
    weekHead.appendChild(el("h2", "", "This Week"));
    if (entry && entry.week) {
      weekHead.appendChild(el("span", "ui-chip", prettyWeek(entry.week)));
    }
    weekCard.appendChild(weekHead);

    if (!entry) {
      weekCard.appendChild(
        el(
          "p",
          "empty",
          hasToken()
            ? "No Sunday check yet. Dr. Hiluluk fills the traffic lights and one line of advice."
            : "Connect GitHub to load your Sunday check, goals, and mood."
        )
      );
    } else {
      var goalsList = Array.isArray(entry.goals) ? entry.goals : [];
      if (!goalsList.length) weekCard.appendChild(el("p", "empty", "No lights this week."));
      goalsList.forEach(function (goal, index) {
        var row = el("div", "light-row");
        var main = el("div", "light-main");
        var light = CompassModel.normalizeLight(goal && goal.light);
        var bulb = el("span", "bulb " + (light ? "bulb-" + light : "bulb-none"));
        bulb.setAttribute("role", "img");
        bulb.setAttribute("aria-label", light ? light + " light" : "No light");
        main.appendChild(bulb);
        var copy = el("div");
        var label = goalLabel(goal, index);
        copy.appendChild(el("p", "goal-name", label));
        if (goal && goal.note) copy.appendChild(el("p", "light-note", String(goal.note)));
        main.appendChild(copy);
        row.appendChild(main);

        var gid = (goal && goal.id) || CompassModel.GOAL_IDS[index] || "";
        var pct = state.doc && state.doc.goalProgress ? state.doc.goalProgress[gid] : null;
        row.appendChild(makeQueueButton({
          kind: "goal",
          text: label,
          goalId: gid,
          light: light,
          percent: pct,
          note: goal && goal.note ? String(goal.note) : ""
        }));
        weekCard.appendChild(row);
      });

      if (entry.advice) {
        var adviceBox = el("div", "advice-box");
        adviceBox.appendChild(el("span", "advice-label", "Weekly advice"));
        adviceBox.appendChild(el("p", "advice-text", String(entry.advice)));
        var adviceFoot = el("div", "suggestion-foot");
        var mood = CompassModel.weekMood(entry);
        if (mood) {
          var bits = [];
          if (mood.mood != null) bits.push("Mood " + formatNum(mood.mood));
          if (mood.energy != null) bits.push("Energy " + formatNum(mood.energy));
          adviceFoot.appendChild(el("span", "ui-chip", bits.join(" · ")));
        } else {
          adviceFoot.appendChild(el("span", "", ""));
        }
        adviceFoot.appendChild(makeQueueButton({
          kind: "week",
          text: String(entry.advice),
          week: entry.week,
          label: "Weekly advice"
        }));
        adviceBox.appendChild(adviceFoot);
        weekCard.appendChild(adviceBox);
      }
    }

    var latestPick = CompassModel.latestByWeek(state.doc && state.doc.weeklyPick);
    if (latestPick && latestPick.text) {
      var pickBox = el("div", "advice-box");
      pickBox.appendChild(el("span", "advice-label", "Weekly pick · " + prettyWeek(latestPick.week)));
      pickBox.appendChild(el("p", "advice-text", String(latestPick.text)));
      var pickFoot = el("div", "suggestion-foot");
      pickFoot.appendChild(el("span", "", ""));
      pickFoot.appendChild(makeQueueButton({
        kind: "week",
        text: String(latestPick.text),
        week: latestPick.week,
        label: "Weekly pick"
      }));
      pickBox.appendChild(pickFoot);
      weekCard.appendChild(pickBox);
    }

    grid.appendChild(weekCard);

    // Right: Top 3 Goals + live progress sliders
    var goalCard = el("section", "ui-card");
    var slots = CompassModel.goalSlots(goals(), state.doc && state.doc.goalProgress);
    var avgPct = slots.length
      ? Math.round(slots.reduce(function (sum, s) { return sum + s.percent; }, 0) / slots.length)
      : 0;
    var goalHead = el("div", "card-head");
    goalHead.appendChild(el("h2", "", "Top 3 Goals"));
    if (goals().length) {
      goalHead.appendChild(el("span", "ui-chip ui-chip--accent", avgPct + "% avg"));
    }
    goalCard.appendChild(goalHead);

    var weekGoalsById = {};
    if (entry && Array.isArray(entry.goals)) {
      entry.goals.forEach(function (g, i) {
        var id = (g && g.id) || CompassModel.GOAL_IDS[i];
        if (id) weekGoalsById[id] = g;
      });
    }

    var hasAnyGoal = goals().length > 0 || Object.keys(weekGoalsById).length > 0;
    if (!hasAnyGoal) {
      goalCard.appendChild(el("p", "empty", "No goals loaded from purpose.md yet."));
    } else {
      slots.forEach(function (slot, idx) {
        var wg = weekGoalsById[slot.id];
        var displayLabel = goals()[idx] || (wg && wg.goal) || slot.label;
        var item = el("div", "goal-item");
        var top = el("div", "goal-top");
        var titleWrap = el("div", "goal-title-wrap");
        titleWrap.appendChild(el("span", "ui-chip", slot.id.toUpperCase()));
        titleWrap.appendChild(el("h3", "", displayLabel));
        top.appendChild(titleWrap);
        var pctEl = el("span", "goal-pct", slot.percent + "%");
        top.appendChild(pctEl);
        item.appendChild(top);

        var bar = el("span", "bar");
        var fill = document.createElement("i");
        fill.style.width = slot.percent + "%";
        bar.appendChild(fill);
        item.appendChild(bar);

        var controls = el("div", "goal-controls");
        var range = document.createElement("input");
        range.type = "range";
        range.min = "0";
        range.max = "100";
        range.value = String(slot.percent);
        range.setAttribute("aria-label", displayLabel + " progress");
        range.addEventListener("input", function () {
          var n = CompassModel.clampProgress(range.value) || 0;
          pctEl.textContent = n + "%";
          fill.style.width = n + "%";
          onProgress(slot.id, n);
        });
        controls.appendChild(range);
        controls.appendChild(makeQueueButton({
          kind: "goal",
          text: displayLabel,
          goalId: slot.id,
          light: wg ? CompassModel.normalizeLight(wg.light) : "",
          percent: slot.percent,
          note: wg && wg.note ? String(wg.note) : ""
        }));
        item.appendChild(controls);
        goalCard.appendChild(item);
      });
    }

    grid.appendChild(goalCard);
    stack.appendChild(grid);
    root.appendChild(stack);
  }

  function onProgress(id, n) {
    if (!state.doc.goalProgress || typeof state.doc.goalProgress !== "object") state.doc.goalProgress = {};
    state.doc.goalProgress[id] = n;
    var pending = readPending();
    pending.progress[id] = n;
    writePending(pending);
    writeCache();
    saveSoon();
  }

  function buildPromptComposer() {
    var form = el("form", "ui-card field-stack");
    form.id = "prompt-form";
    var head = el("div", "card-head");
    head.style.marginBottom = "0";
    head.appendChild(el("h2", "", "Add Custom Question"));
    head.appendChild(el("span", "ui-chip", "Daily Speaking"));
    form.appendChild(head);

    var promptWrap = el("div");
    var promptLabel = el("label", "field-label", "Speaking question");
    promptLabel.setAttribute("for", "new-prompt-text");
    var promptArea = el("textarea", "ui-textarea");
    promptArea.id = "new-prompt-text";
    promptArea.maxLength = 320;
    promptArea.placeholder = "What is the most important decision I am avoiding this week, and why?";
    promptWrap.appendChild(promptLabel);
    promptWrap.appendChild(promptArea);
    form.appendChild(promptWrap);

    var ctxWrap = el("div");
    var ctxLabel = el("label", "field-label", "Context (optional)");
    ctxLabel.setAttribute("for", "new-prompt-context");
    var ctxInput = el("input", "ui-input");
    ctxInput.id = "new-prompt-context";
    ctxInput.maxLength = 200;
    ctxInput.placeholder = "Goal note, reflection cue, or background";
    ctxWrap.appendChild(ctxLabel);
    ctxWrap.appendChild(ctxInput);
    form.appendChild(ctxWrap);

    var row = el("div", "form-row-2");
    var catWrap = el("div");
    var catLabel = el("label", "field-label", "Category");
    catLabel.setAttribute("for", "new-prompt-category");
    var catSel = el("select", "ui-select");
    catSel.id = "new-prompt-category";
    [
      ["custom", "Custom"],
      ["goal", "Goal"],
      ["week", "Week"],
      ["win", "Win"],
      ["better", "1% Better"],
      ["purpose", "Purpose"]
    ].forEach(function (pair) {
      var opt = el("option", "", pair[1]);
      opt.value = pair[0];
      catSel.appendChild(opt);
    });
    catWrap.appendChild(catLabel);
    catWrap.appendChild(catSel);
    row.appendChild(catWrap);

    var goalWrap = el("div");
    var goalLabelEl = el("label", "field-label", "Link to goal");
    goalLabelEl.setAttribute("for", "new-prompt-goal");
    var goalSel = el("select", "ui-select");
    goalSel.id = "new-prompt-goal";
    var noneOpt = el("option", "", "None");
    noneOpt.value = "";
    goalSel.appendChild(noneOpt);
    CompassModel.goalSlots(goals(), state.doc && state.doc.goalProgress).forEach(function (slot, i) {
      var lbl = goals()[i] || slot.label;
      var opt = el("option", "", slot.id.toUpperCase() + " · " + lbl);
      opt.value = slot.id;
      goalSel.appendChild(opt);
    });
    goalWrap.appendChild(goalLabelEl);
    goalWrap.appendChild(goalSel);
    row.appendChild(goalWrap);
    form.appendChild(row);

    var pinLabel = el("label", "check-row");
    var pinBox = document.createElement("input");
    pinBox.type = "checkbox";
    pinBox.id = "new-prompt-pin";
    pinLabel.appendChild(pinBox);
    pinLabel.appendChild(document.createTextNode("Pin for tomorrow's Daily Speaking"));
    form.appendChild(pinLabel);

    var actions = el("div", "form-actions");
    var submit = el("button", "ui-btn", "Add to Queue");
    submit.type = "submit";
    actions.appendChild(submit);
    form.appendChild(actions);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var text = promptArea.value.trim();
      if (!text) {
        promptArea.focus();
        return;
      }
      addSpeakingPrompt(
        {
          prompt: text,
          context: ctxInput.value.trim(),
          category: catSel.value,
          goalId: goalSel.value,
          tags: ["compass"]
        },
        { pin: pinBox.checked }
      );
    });

    return form;
  }

  function buildPromptCard(item, isPinned) {
    var card = el("article", "ui-card prompt-card" + (isPinned ? " is-pinned" : ""));

    if (state.editingPromptId === item.id) {
      var editForm = el("form", "field-stack");
      var pArea = el("textarea", "ui-textarea");
      pArea.value = item.prompt || "";
      pArea.maxLength = 320;
      pArea.setAttribute("aria-label", "Edit speaking question");
      var cInput = el("input", "ui-input");
      cInput.value = item.context || "";
      cInput.maxLength = 200;
      cInput.placeholder = "Optional context";
      cInput.setAttribute("aria-label", "Edit context");

      var editRow = el("div", "form-row-2");
      var catSel = el("select", "ui-select");
      catSel.setAttribute("aria-label", "Category");
      Object.keys(CATEGORY_LABELS).forEach(function (k) {
        var opt = el("option", "", CATEGORY_LABELS[k]);
        opt.value = k;
        if (k === (item.category || "custom")) opt.selected = true;
        catSel.appendChild(opt);
      });
      var goalSel = el("select", "ui-select");
      goalSel.setAttribute("aria-label", "Goal link");
      var noneOpt = el("option", "", "No goal");
      noneOpt.value = "";
      goalSel.appendChild(noneOpt);
      CompassModel.GOAL_IDS.forEach(function (gid, idx) {
        var opt = el("option", "", gid.toUpperCase() + (goals()[idx] ? " · " + goals()[idx] : ""));
        opt.value = gid;
        if (gid === item.goalId) opt.selected = true;
        goalSel.appendChild(opt);
      });
      editRow.appendChild(catSel);
      editRow.appendChild(goalSel);

      var btnRow = el("div", "form-actions");
      var saveBtn = el("button", "ui-btn ui-btn-sm", "Save Changes");
      saveBtn.type = "submit";
      var cancelBtn = el("button", "ui-btn ui-btn-ghost ui-btn-sm", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.addEventListener("click", function () {
        state.editingPromptId = null;
        renderSpeaking();
      });
      btnRow.appendChild(saveBtn);
      btnRow.appendChild(cancelBtn);

      editForm.appendChild(pArea);
      editForm.appendChild(cInput);
      editForm.appendChild(editRow);
      editForm.appendChild(btnRow);
      editForm.addEventListener("submit", function (event) {
        event.preventDefault();
        if (!pArea.value.trim()) {
          pArea.focus();
          return;
        }
        saveEditedPrompt(item.id, {
          prompt: pArea.value.trim(),
          context: cInput.value.trim(),
          category: catSel.value,
          goalId: goalSel.value
        });
      });
      card.appendChild(editForm);
      return card;
    }

    var meta = el("div", "prompt-meta");
    if (isPinned) meta.appendChild(el("span", "ui-chip ui-chip--green", "Pinned for tomorrow"));
    meta.appendChild(el("span", "ui-chip ui-chip--accent", CATEGORY_LABELS[item.category] || "Custom"));
    if (item.goalId) meta.appendChild(el("span", "ui-chip", item.goalId.toUpperCase()));
    if (item.updatedAt && item.updatedAt.length >= 10) {
      meta.appendChild(el("span", "ui-chip", prettyDay(item.updatedAt.slice(0, 10))));
    }
    card.appendChild(meta);

    card.appendChild(el("p", "prompt-text", item.prompt));
    if (item.context) card.appendChild(el("p", "prompt-context", item.context));

    var actions = el("div", "prompt-actions");
    actions.appendChild(makePracticeLink(item, "Practice in Speaking →"));

    var secondary = el("div", "prompt-secondary-actions");
    var pinBtn = el(
      "button",
      "ui-btn ui-btn-sm " + (isPinned ? "ui-btn-ghost" : "ui-btn-subtle"),
      isPinned ? "Unpin" : "Pin"
    );
    pinBtn.type = "button";
    pinBtn.addEventListener("click", function () { togglePinPrompt(item.id); });
    secondary.appendChild(pinBtn);

    var editBtn = el("button", "ui-btn ui-btn-subtle ui-btn-sm", "Edit");
    editBtn.type = "button";
    editBtn.addEventListener("click", function () {
      state.editingPromptId = item.id;
      renderSpeaking();
    });
    secondary.appendChild(editBtn);

    var retireBtn = el("button", "ui-btn ui-btn-subtle ui-btn-sm", "Retire");
    retireBtn.type = "button";
    retireBtn.addEventListener("click", function () { toggleRetirePrompt(item.id); });
    secondary.appendChild(retireBtn);

    actions.appendChild(secondary);
    card.appendChild(actions);
    return card;
  }

  function renderSpeaking() {
    var root = document.getElementById("panel-speaking");
    if (!root) return;
    if (
      document.activeElement &&
      root.contains(document.activeElement) &&
      (document.activeElement.tagName === "TEXTAREA" || document.activeElement.tagName === "INPUT")
    ) {
      return;
    }
    clear(root);

    var stack = el("div", "stack");
    stack.appendChild(buildSpotlightCard(true));

    var layout = el("div", "speaking-layout");

    // Left / Main column: Active Queue + Composer + Retired Archive
    var mainCol = el("div", "stack");
    var active = CompassModel.sortPrompts(activePrompts(), state.doc && state.doc.pinnedPromptId);

    var queueHead = el("div", "card-head");
    queueHead.style.marginBottom = "0";
    queueHead.appendChild(el("h2", "", "Active Speaking Queue"));
    queueHead.appendChild(el("span", "ui-chip ui-chip--accent", active.length + " active"));
    mainCol.appendChild(queueHead);

    if (!active.length) {
      mainCol.appendChild(
        el(
          "p",
          "ui-card empty",
          "Your speaking queue is empty. Add a custom question below or pick a smart suggestion from your Compass."
        )
      );
    } else {
      active.forEach(function (item) {
        var isPinned = !!(state.doc && state.doc.pinnedPromptId && state.doc.pinnedPromptId === item.id);
        mainCol.appendChild(buildPromptCard(item, isPinned));
      });
    }

    mainCol.appendChild(buildPromptComposer());

    var retired = CompassModel.sortPrompts(retiredPrompts(), null);
    if (retired.length) {
      var details = document.createElement("details");
      details.className = "ui-card retired-fold";
      details.appendChild(el("summary", "", "Retired questions (" + retired.length + ")"));
      var retiredStack = el("div", "stack");
      retiredStack.style.marginTop = "12px";
      retired.forEach(function (item) {
        var row = el("div", "suggestion-item");
        var meta = el("div", "prompt-meta");
        meta.appendChild(el("span", "ui-chip", CATEGORY_LABELS[item.category] || "Custom"));
        if (item.goalId) meta.appendChild(el("span", "ui-chip", item.goalId.toUpperCase()));
        meta.appendChild(el("span", "ui-chip", "Retired"));
        row.appendChild(meta);
        row.appendChild(el("p", "suggestion-prompt", item.prompt));
        if (item.context) row.appendChild(el("p", "prompt-context", item.context));
        var foot = el("div", "form-actions");
        var restoreBtn = el("button", "ui-btn ui-btn-ghost ui-btn-sm", "Restore");
        restoreBtn.type = "button";
        restoreBtn.addEventListener("click", function () { toggleRetirePrompt(item.id); });
        foot.appendChild(restoreBtn);
        var practice = el("a", "ui-btn ui-btn-subtle ui-btn-sm", "Practice →");
        practice.href = CompassModel.speakingDeepLink(item);
        foot.appendChild(practice);
        row.appendChild(foot);
        retiredStack.appendChild(row);
      });
      details.appendChild(retiredStack);
      mainCol.appendChild(details);
    }

    layout.appendChild(mainCol);

    // Right column: Smart Suggestions from Compass
    var sideCol = el("section", "ui-card stack");
    var sugHead = el("div", "card-head");
    sugHead.style.marginBottom = "0";
    sugHead.appendChild(el("h2", "", "Suggested from Compass"));
    var suggestions = CompassModel.suggestPrompts(state.purpose, state.doc);
    sugHead.appendChild(el("span", "ui-chip", suggestions.length + " ready"));
    sideCol.appendChild(sugHead);
    sideCol.appendChild(
      el(
        "p",
        "muted-copy",
        "Turn your live goals, weekly focus, wins, and 1% habits into speaking questions in one tap."
      )
    );

    if (!suggestions.length) {
      sideCol.appendChild(
        el(
          "p",
          "empty",
          "All caught up — your current goals and reflections are already queued or ready for new entries."
        )
      );
    } else {
      suggestions.forEach(function (draft) {
        var box = el("div", "suggestion-item");
        var meta = el("div", "prompt-meta");
        var srcLabel = draft.sourceLabel || CATEGORY_LABELS[draft.category] || "Compass";
        meta.appendChild(el("span", "ui-chip ui-chip--accent", srcLabel));
        if (draft.goalId && srcLabel.toUpperCase().indexOf(draft.goalId.toUpperCase()) < 0) {
          meta.appendChild(el("span", "ui-chip", draft.goalId.toUpperCase()));
        }
        box.appendChild(meta);
        box.appendChild(el("p", "suggestion-prompt", draft.prompt));
        if (draft.context) box.appendChild(el("p", "prompt-context", draft.context));
        var foot = el("div", "form-actions");
        var addBtn = el("button", "ui-btn ui-btn-sm", "+ Add to Queue");
        addBtn.type = "button";
        addBtn.addEventListener("click", function () { addSpeakingPrompt(draft); });
        foot.appendChild(addBtn);
        var addPinBtn = el("button", "ui-btn ui-btn-ghost ui-btn-sm", "Add & Pin");
        addPinBtn.type = "button";
        addPinBtn.addEventListener("click", function () { addSpeakingPrompt(draft, { pin: true }); });
        foot.appendChild(addPinBtn);
        box.appendChild(foot);
        sideCol.appendChild(box);
      });
    }

    layout.appendChild(sideCol);
    stack.appendChild(layout);
    root.appendChild(stack);
  }

  function renderWins() {
    var count = document.getElementById("win-count");
    var list = document.getElementById("wins-list");
    var input = document.getElementById("win-text");
    var button = document.querySelector("#win-form button");
    var today = todayKey();
    var used = CompassModel.countOn(state.doc && state.doc.wins, today);
    if (count) count.textContent = used + " of 3 tonight";
    if (button) button.disabled = used >= 3 || !(input && input.value.trim());
    if (input) input.disabled = used >= 3;
    if (!list) return;
    clear(list);
    var wins = (state.doc && state.doc.wins) || [];
    if (!wins.length) {
      list.appendChild(el("p", "ui-card empty", "No wins logged yet. Add one from today above."));
      return;
    }
    var moods = CompassJournal.series(state.journal);
    var groups = {};
    var order = [];
    wins.forEach(function (win) {
      if (!win || !win.text) return;
      var date = win.date || "";
      if (!groups[date]) {
        groups[date] = [];
        order.push(date);
      }
      groups[date].push(win);
    });
    order.sort(function (a, b) { return a < b ? 1 : a > b ? -1 : 0; });
    order.forEach(function (date) {
      var mood = moods[date] ? moods[date].mood : null;
      var isLow = mood != null && mood <= 2;
      var card = el("article", "ui-card win-day" + (isLow ? " is-low" : ""));
      var header = document.createElement("header");
      header.appendChild(el("h3", "", date ? prettyDay(date) : "Undated"));
      if (isLow) header.appendChild(el("span", "ui-chip ui-chip--yellow", "Low mood · " + mood));
      else if (mood != null) header.appendChild(el("span", "ui-chip", "Mood " + mood));
      card.appendChild(header);

      var ul = el("ul", "win-items");
      groups[date].forEach(function (win) {
        var li = el("li", "win-item");
        li.appendChild(el("span", "win-item-text", win.text));
        li.appendChild(makeQueueButton({ kind: "win", text: win.text, date: date }));
        ul.appendChild(li);
      });
      card.appendChild(ul);
      list.appendChild(card);
    });
  }

  function renderBetter() {
    var count = document.getElementById("better-count");
    var input = document.getElementById("better-text");
    var button = document.querySelector("#better-form button");
    var stats = document.getElementById("better-stats");
    var curve = document.getElementById("curve");
    var betterList = document.getElementById("better-list");
    var pick = document.getElementById("pick");
    var today = todayKey();
    var logged = CompassModel.countOn(state.doc && state.doc.better, today) > 0;
    var run = CompassModel.streak(state.doc && state.doc.better, today);
    var n = CompassModel.distinctDays(state.doc && state.doc.better).length;

    if (count) {
      count.textContent = logged ? "Logged today" : "One a day";
      count.className = "ui-chip" + (logged ? " ui-chip--green" : "");
    }
    if (button) button.disabled = logged || !(input && input.value.trim());
    if (input) input.disabled = logged;

    if (stats) {
      clear(stats);
      var strip = el("div", "stat-strip");
      [
        [String(run), "Day streak"],
        [String(n), "Total days"],
        [CompassModel.formatMultiple(n), "1.01ⁿ today"]
      ].forEach(function (item) {
        var tile = el("div", "stat-tile");
        tile.appendChild(el("span", "stat-value", item[0]));
        tile.appendChild(el("span", "stat-label", item[1]));
        strip.appendChild(tile);
      });
      stats.appendChild(strip);
    }

    if (curve) {
      clear(curve);
      var wrap = el("section", "ui-card");
      var head = el("div", "card-head");
      head.appendChild(el("h2", "", "Compounding Curve"));
      head.appendChild(el("span", "ui-chip", "365d ≈ 37.8×"));
      wrap.appendChild(head);
      wrap.appendChild(curveSvg(n));
      curve.appendChild(wrap);
    }

    if (betterList) {
      clear(betterList);
      var entries = ((state.doc && state.doc.better) || [])
        .filter(function (b) { return b && b.text; })
        .slice()
        .sort(function (a, b) { return String(b.date || "").localeCompare(String(a.date || "")); })
        .slice(0, 6);
      if (entries.length) {
        var listCard = el("section", "ui-card");
        var listHead = el("div", "card-head");
        listHead.appendChild(el("h2", "", "Recent 1% Shifts"));
        listHead.appendChild(el("span", "ui-chip", entries.length + " shown"));
        listCard.appendChild(listHead);
        var ul = el("ul", "win-items");
        entries.forEach(function (item) {
          var li = el("li", "win-item");
          var copy = el("div");
          copy.appendChild(el("p", "win-item-text", item.text));
          if (item.date) copy.appendChild(el("p", "when", prettyDay(item.date)));
          li.appendChild(copy);
          li.appendChild(makeQueueButton({ kind: "better", text: item.text, date: item.date }));
          ul.appendChild(li);
        });
        listCard.appendChild(ul);
        betterList.appendChild(listCard);
      }
    }

    if (pick) {
      clear(pick);
      var latest = CompassModel.latestByWeek(state.doc && state.doc.weeklyPick);
      if (latest && latest.text) {
        var cardPick = el("section", "ui-card");
        var pHead = el("div", "card-head");
        pHead.appendChild(el("h2", "", "Weekly Pick"));
        pHead.appendChild(el("span", "ui-chip", prettyWeek(latest.week)));
        cardPick.appendChild(pHead);
        cardPick.appendChild(el("p", "advice-text", latest.text));
        var foot = el("div", "q-foot");
        foot.appendChild(el("span", "", ""));
        foot.appendChild(makeQueueButton({
          kind: "week",
          text: latest.text,
          week: latest.week,
          label: "Weekly pick"
        }));
        cardPick.appendChild(foot);
        pick.appendChild(cardPick);
      }
    }
  }

  function curveSvg(n) {
    var maxN = Math.max(365, n);
    var width = 360;
    var height = 160;
    var padL = 32;
    var padR = 14;
    var padT = 14;
    var padB = 24;
    var innerW = width - padL - padR;
    var innerH = height - padT - padB;
    var top = CompassModel.compound(maxN);
    var svg = svgEl("svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("class", "chart");
    svg.setAttribute("role", "img");
    svg.setAttribute(
      "aria-label",
      "Compounding curve. Day " + n + " is " + CompassModel.formatMultiple(n) + ". 365 days is about 37.8 times."
    );
    function xAt(day) { return padL + innerW * day / maxN; }
    function yAt(day) {
      var value = CompassModel.compound(day);
      return padT + innerH * (1 - (value - 1) / (top - 1));
    }

    [0, 0.5, 1].forEach(function (frac) {
      var y = padT + innerH * frac;
      var line = svgEl("line");
      line.setAttribute("class", "chart-grid");
      line.setAttribute("x1", String(padL));
      line.setAttribute("x2", String(width - padR));
      line.setAttribute("y1", y.toFixed(1));
      line.setAttribute("y2", y.toFixed(1));
      svg.appendChild(line);
    });

    var d = "";
    var steps = 60;
    var i;
    for (i = 0; i <= steps; i++) {
      var day = maxN * i / steps;
      d += (i === 0 ? "M" : "L") + xAt(day).toFixed(1) + " " + yAt(day).toFixed(1) + " ";
    }
    var area = svgEl("path");
    area.setAttribute("class", "curve-area");
    area.setAttribute(
      "d",
      d.trim() + " L" + xAt(maxN).toFixed(1) + " " + (padT + innerH).toFixed(1) +
      " L" + padL + " " + (padT + innerH).toFixed(1) + " Z"
    );
    svg.appendChild(area);

    var path = svgEl("path");
    path.setAttribute("class", "curve-line");
    path.setAttribute("d", d.trim());
    svg.appendChild(path);

    var point = svgEl("circle");
    point.setAttribute("class", "curve-today");
    point.setAttribute("cx", xAt(Math.min(n, maxN)).toFixed(1));
    point.setAttribute("cy", yAt(Math.min(n, maxN)).toFixed(1));
    point.setAttribute("r", "5.5");
    svg.appendChild(point);

    var start = svgEl("text");
    start.setAttribute("x", String(padL));
    start.setAttribute("y", String(height - 6));
    start.textContent = "Day 0";
    svg.appendChild(start);

    var end = svgEl("text");
    end.setAttribute("x", String(width - padR));
    end.setAttribute("y", String(height - 6));
    end.setAttribute("text-anchor", "end");
    end.textContent = "Day " + maxN;
    svg.appendChild(end);
    return svg;
  }

  function avgOf(days, field) {
    var sum = 0;
    var count = 0;
    days.forEach(function (d) {
      if (d[field] != null) {
        sum += d[field];
        count++;
      }
    });
    return count ? sum / count : null;
  }

  function renderMood() {
    var summaryHost = document.getElementById("mood-summary");
    var host = document.getElementById("mood-chart");
    var tableHost = document.getElementById("mood-table");
    if (!host) return;
    clear(summaryHost);
    clear(host);
    clear(tableHost);

    var days = CompassJournal.lastNDays(state.journal, todayKey(), 30);
    var any = days.some(function (day) {
      return day.mood != null || day.energy != null || day.sleep != null;
    });

    if (summaryHost) {
      var moodAvg = avgOf(days, "mood");
      var energyAvg = avgOf(days, "energy");
      var sleepAvg = avgOf(days, "sleep");
      var strip = el("div", "stat-strip");
      [
        [moodAvg == null ? "—" : formatNum(moodAvg) + "/5", "30d Mood"],
        [energyAvg == null ? "—" : formatNum(energyAvg) + "/5", "30d Energy"],
        [sleepAvg == null ? "—" : formatNum(sleepAvg) + "h", "30d Sleep"]
      ].forEach(function (pair) {
        var tile = el("div", "stat-tile");
        tile.appendChild(el("span", "stat-value", pair[0]));
        tile.appendChild(el("span", "stat-label", pair[1]));
        strip.appendChild(tile);
      });
      summaryHost.appendChild(strip);
    }

    var card = el("section", "ui-card");
    var head = el("div", "card-head");
    head.appendChild(el("h2", "", "Last 30 Days"));
    head.appendChild(el("span", "ui-chip", "Mood · Energy · Sleep"));
    card.appendChild(head);
    card.appendChild(chartSvg(days));
    card.appendChild(legend());

    var note = "";
    if (!hasToken() && !readJson(CACHE_KEY, null)) note = "Connect GitHub to load mood, energy, and sleep.";
    else if (state.journalMissing) note = "journal.json is not in the sync repo yet.";
    else if (!any) note = "No mood, energy, or sleep entries in the last 30 days.";
    if (note) {
      var p = el("p", "empty", note);
      p.style.marginTop = "10px";
      card.appendChild(p);
    }
    host.appendChild(card);
    tableHost.appendChild(moodTable(days));
  }

  function legend() {
    var list = el("ul", "legend");
    [
      ["swatch-mood", "Mood (1–5)"],
      ["swatch-energy", "Energy (1–5)"],
      ["swatch-sleep", "Sleep (hours)"]
    ].forEach(function (item) {
      var li = document.createElement("li");
      var swatch = document.createElement("i");
      swatch.className = item[0];
      li.appendChild(swatch);
      li.appendChild(document.createTextNode(item[1]));
      list.appendChild(li);
    });
    return list;
  }

  function chartSvg(days) {
    var width = 360;
    var height = 200;
    var padL = 24;
    var padR = 28;
    var padT = 16;
    var padB = 26;
    var innerW = width - padL - padR;
    var innerH = height - padT - padB;
    var svg = svgEl("svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("class", "chart");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Mood, energy, and sleep for the last 30 days. Mood and energy use 1 to 5. Sleep uses hours.");

    function xAt(i) {
      if (days.length <= 1) return padL + innerW / 2;
      return padL + innerW * i / (days.length - 1);
    }
    function yScore(value) {
      return padT + innerH * (5 - value) / 4;
    }
    function ySleep(hours) {
      var clamped = Math.max(0, Math.min(12, hours));
      return padT + innerH * (1 - clamped / 12);
    }
    function path(read, yOf) {
      var d = "";
      var drawing = false;
      days.forEach(function (day, i) {
        var value = read(day);
        if (value == null) {
          drawing = false;
          return;
        }
        d += (drawing ? "L" : "M") + xAt(i).toFixed(1) + " " + yOf(value).toFixed(1) + " ";
        drawing = true;
      });
      return d.trim();
    }

    [1, 2, 3, 4, 5].forEach(function (tick) {
      var y = yScore(tick);
      var gridLine = svgEl("line");
      gridLine.setAttribute("class", "chart-grid");
      gridLine.setAttribute("x1", String(padL));
      gridLine.setAttribute("x2", String(width - padR));
      gridLine.setAttribute("y1", y.toFixed(1));
      gridLine.setAttribute("y2", y.toFixed(1));
      svg.appendChild(gridLine);

      var text = svgEl("text");
      text.setAttribute("x", "2");
      text.setAttribute("y", String(y + 3));
      text.textContent = String(tick);
      svg.appendChild(text);
    });

    var sleepAxis = svgEl("text");
    sleepAxis.setAttribute("x", String(width - 2));
    sleepAxis.setAttribute("y", "13");
    sleepAxis.setAttribute("text-anchor", "end");
    sleepAxis.textContent = "12h";
    svg.appendChild(sleepAxis);

    var mood = svgEl("path");
    var energy = svgEl("path");
    var sleep = svgEl("path");
    mood.setAttribute("class", "line-mood");
    energy.setAttribute("class", "line-energy");
    sleep.setAttribute("class", "line-sleep");
    mood.setAttribute("d", path(function (day) { return day.mood; }, yScore));
    energy.setAttribute("d", path(function (day) { return day.energy; }, yScore));
    sleep.setAttribute("d", path(function (day) { return day.sleep; }, ySleep));
    svg.appendChild(mood);
    svg.appendChild(energy);
    svg.appendChild(sleep);

    days.forEach(function (day, i) {
      if (day.mood != null) {
        var dot = svgEl("circle");
        dot.setAttribute("class", "dot-mood");
        dot.setAttribute("cx", xAt(i).toFixed(1));
        dot.setAttribute("cy", yScore(day.mood).toFixed(1));
        dot.setAttribute("r", "2.6");
        svg.appendChild(dot);
      }
      if (i !== 0 && i !== 14 && i !== days.length - 1) return;
      var label = svgEl("text");
      label.setAttribute("x", String(xAt(i)));
      label.setAttribute("y", String(height - 6));
      label.setAttribute("text-anchor", i === 0 ? "start" : i === days.length - 1 ? "end" : "middle");
      label.textContent = prettyDay(day.date);
      svg.appendChild(label);
    });
    return svg;
  }

  function moodTable(days) {
    var details = document.createElement("details");
    details.className = "ui-card table-fold";
    details.appendChild(el("summary", "", "30-day data table"));
    var wrap = el("div", "data-wrap");
    var table = el("table", "data");
    var head = document.createElement("tr");
    ["Day", "Mood", "Energy", "Sleep"].forEach(function (name) {
      head.appendChild(el("th", "", name));
    });
    table.appendChild(head);
    days.slice().reverse().forEach(function (day) {
      var row = document.createElement("tr");
      row.appendChild(el("td", "", prettyDay(day.date)));
      row.appendChild(el("td", "", day.mood == null ? "—" : String(day.mood)));
      row.appendChild(el("td", "", day.energy == null ? "—" : String(day.energy)));
      row.appendChild(el("td", "", day.sleep == null ? "—" : formatNum(day.sleep) + "h"));
      table.appendChild(row);
    });
    wrap.appendChild(table);
    details.appendChild(wrap);
    return details;
  }

  function renderPurpose() {
    var root = document.getElementById("panel-purpose");
    if (!root) return;
    clear(root);
    var stack = el("div", "stack");

    if (!hasToken() && !readJson(CACHE_KEY, null)) {
      stack.appendChild(el("p", "ui-card empty", "Connect GitHub to load your purpose.md reflections, values, and vision."));
    } else if (state.purposeMissing) {
      stack.appendChild(el("p", "ui-card empty", "purpose.md is not in the sync repo yet."));
    }

    // Values & 1-Year Vision up top
    var topGrid = el("div", "grid-2");

    var values = (state.purpose && state.purpose.values) || [];
    var valueCard = el("section", "ui-card");
    var vHead = el("div", "card-head");
    vHead.appendChild(el("h2", "", "Core Values"));
    if (values.length) vHead.appendChild(el("span", "ui-chip", values.length + " values"));
    valueCard.appendChild(vHead);
    if (!values.length) {
      valueCard.appendChild(el("p", "empty", "No values in purpose.md yet."));
    } else {
      var ul = el("ul", "values");
      values.forEach(function (value) { ul.appendChild(el("li", "ui-chip ui-chip--accent", value)); });
      valueCard.appendChild(ul);
    }
    topGrid.appendChild(valueCard);

    var visionCard = el("section", "ui-card");
    var visHead = el("div", "card-head");
    visHead.appendChild(el("h2", "", "1-Year Vision"));
    if (state.purpose && state.purpose.vision) {
      visHead.appendChild(makeQueueButton({ kind: "purpose", text: state.purpose.vision }));
    }
    visionCard.appendChild(visHead);
    visionCard.appendChild(
      el(
        "p",
        state.purpose && state.purpose.vision ? "vision" : "empty",
        (state.purpose && state.purpose.vision) || "No vision in purpose.md yet."
      )
    );
    topGrid.appendChild(visionCard);
    stack.appendChild(topGrid);

    // Nine Purpose Questions
    var questions = state.purpose && state.purpose.questions && state.purpose.questions.length
      ? state.purpose.questions
      : CompassPurpose.empty().questions;

    questions.forEach(function (q, index) {
      var card = el("article", "ui-card q");
      var qHead = el("div", "card-head");
      qHead.style.marginBottom = "8px";
      qHead.appendChild(el("span", "ui-chip", "Q" + (index + 1)));
      qHead.appendChild(makeQueueButton({
        kind: "purpose",
        text: q.text,
        latestText: q.latest && q.latest.text ? q.latest.text : ""
      }));
      card.appendChild(qHead);
      card.appendChild(el("h3", "", q.text));
      if (q.latest && q.latest.text) {
        card.appendChild(el("p", "latest", q.latest.text));
        if (q.latest.date) card.appendChild(el("p", "when", q.latest.date));
      } else {
        card.appendChild(el("p", "muted-copy", "No answer yet."));
      }
      if (q.past && q.past.length) {
        var past = document.createElement("details");
        past.className = "past";
        past.appendChild(el("summary", "", "Past answers (" + q.past.length + ")"));
        var list = document.createElement("ul");
        q.past.forEach(function (item) {
          var line = item.date ? item.date + " · " + item.text : item.text;
          list.appendChild(el("li", "", line));
        });
        past.appendChild(list);
        card.appendChild(past);
      }
      stack.appendChild(card);
    });

    var extras = (state.purpose && state.purpose.extras) || [];
    extras.forEach(function (extra) {
      var card = el("section", "ui-card");
      if (extra.title) card.appendChild(el("h2", "", extra.title));
      card.appendChild(el("p", "vision", extra.text || ""));
      stack.appendChild(card);
    });
    root.appendChild(stack);
  }

  function updateSpeakingBadge() {
    var badge = document.getElementById("tab-speaking-badge");
    if (!badge) return;
    var count = activePrompts().length;
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }

  function render() {
    updateSpeakingBadge();
    renderFocus();
    renderSpeaking();
    renderWins();
    renderBetter();
    renderMood();
    renderPurpose();
  }

  function normalizeTab(raw) {
    var name = String(raw || "").replace(/^#/, "").toLowerCase();
    if (HASH_ALIASES[name]) return HASH_ALIASES[name];
    return TABS.indexOf(name) >= 0 ? name : "focus";
  }

  function showTab(name) {
    var target = normalizeTab(name);
    document.querySelectorAll("[data-panel]").forEach(function (panel) {
      panel.hidden = panel.getAttribute("data-panel") !== target;
    });
    document.querySelectorAll(".tabbar a").forEach(function (link) {
      if (link.getAttribute("data-tab") === target) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
  }

  function addEntry(kind, text) {
    var clean = String(text || "").trim();
    if (!clean) return;
    var today = todayKey();
    var list = kind === "wins" ? state.doc.wins : state.doc.better;
    if (!Array.isArray(list)) {
      list = [];
      state.doc[kind] = list;
    }
    var limit = kind === "wins" ? 3 : 1;
    if (CompassModel.countOn(list, today) >= limit) return;
    var item = { date: today, text: clean, createdBy: "dong" };
    list.push(item);
    var pending = readPending();
    pending[kind].push(item);
    writePending(pending);
    writeCache();
    if (kind === "wins") {
      var input = document.getElementById("win-text");
      if (input) input.value = "";
    } else {
      var betterInput = document.getElementById("better-text");
      if (betterInput) betterInput.value = "";
    }
    render();
    showToast(kind === "wins" ? "Win saved" : "1% shift logged");
    if (!hasToken()) {
      setStatus("Saved locally", false);
      return;
    }
    setStatus("Saving…", false);
    saveNow();
  }

  function bindForms() {
    document.getElementById("win-form").addEventListener("submit", function (event) {
      event.preventDefault();
      addEntry("wins", document.getElementById("win-text").value);
    });
    document.getElementById("better-form").addEventListener("submit", function (event) {
      event.preventDefault();
      addEntry("better", document.getElementById("better-text").value);
    });
    document.getElementById("win-text").addEventListener("input", renderWins);
    document.getElementById("better-text").addEventListener("input", renderBetter);
    document.getElementById("btn-connect").addEventListener("click", function () {
      if (!ensureConfig()) {
        setStatus("Local mode", false);
        return;
      }
      loadAll();
    });
    document.getElementById("btn-low").addEventListener("click", openTools);
    document.getElementById("tools-close").addEventListener("click", closeTools);
    document.getElementById("tool-picks").addEventListener("click", function (event) {
      var button = event.target.closest("[data-tool]");
      if (!button) return;
      startTool(button.getAttribute("data-tool"));
    });
    window.addEventListener("hashchange", function () { showTab(location.hash); });
    window.addEventListener("storage", function (event) {
      if (event.key === "dong-ui-theme" && window.DongUI && typeof window.DongUI.initTheme === "function") {
        window.DongUI.initTheme();
      }
    });
  }

  function openTools() {
    var dialog = document.getElementById("tools");
    clear(document.getElementById("tool-stage"));
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
  }

  function closeTools() {
    stopTool();
    var dialog = document.getElementById("tools");
    if (dialog.open) dialog.close();
  }

  function stopTool() {
    if (toolTimer) clearInterval(toolTimer);
    toolTimer = null;
  }

  function startTool(name) {
    stopTool();
    var stage = document.getElementById("tool-stage");
    clear(stage);
    if (name === "breathe") mountBreath(stage);
    else if (name === "walk") mountTimed(stage, "Walk for two minutes. Name five things you can see, four you can feel, and three you can hear.");
    else mountReframe(stage);
  }

  function mountClock(stage, onTick) {
    var clockNode = el("p", "clock", "2:00");
    stage.appendChild(clockNode);
    var started = Date.now();
    toolTimer = setInterval(function () {
      var left = Math.max(0, 120000 - (Date.now() - started));
      clockNode.textContent = clock(left);
      if (onTick) onTick(Date.now() - started, left);
      if (left <= 0) {
        stopTool();
        clockNode.textContent = "0:00";
      }
    }, 200);
    return clockNode;
  }

  function mountBreath(stage) {
    var circle = el("div", "breath");
    var name = el("b", "", "Inhale");
    var count = el("span", "", "4");
    circle.appendChild(name);
    circle.appendChild(count);
    stage.appendChild(circle);
    stage.appendChild(el("p", "prompt", "Inhale 4, hold 4, exhale 4, hold 4."));
    requestAnimationFrame(function () { circle.classList.add("is-open"); });
    mountClock(stage, function (elapsed, left) {
      if (left <= 0) {
        name.textContent = "Done";
        count.textContent = "";
        return;
      }
      var phase = CompassModel.breathePhase(elapsed);
      name.textContent = phase.name;
      count.textContent = String(phase.count);
      circle.classList.toggle("is-open", phase.open);
    });
  }

  function mountTimed(stage, text) {
    stage.appendChild(el("p", "prompt", text));
    mountClock(stage);
  }

  function mountReframe(stage) {
    stage.appendChild(el("p", "prompt", "Same facts, a kinder story. This stays on this screen."));
    var form = el("div", "reframe");
    ["What happened, in one sentence?", "What story am I adding?", "What else could be true?"].forEach(function (label) {
      var field = el("label", "", label);
      var box = document.createElement("textarea");
      box.maxLength = 240;
      field.appendChild(box);
      form.appendChild(field);
    });
    stage.appendChild(form);
    mountClock(stage);
  }

  function boot() {
    if (booted) return;
    booted = true;
    bindForms();
    bootFromCache();
    if (!location.hash) history.replaceState(null, "", "#focus");
    showTab(location.hash);
    setStatus(hasToken() ? "" : "Local mode", false);
    render();
    if (hasToken()) loadAll();
    window.addEventListener("focus", function () {
      if (hasToken()) loadAll();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
