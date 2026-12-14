/*
 * Executes popup.js for real, in a stubbed Chrome + DOM.
 *
 * This is the closest thing to opening the popup that runs without a browser.
 * It catches the failures a syntax check misses:
 *   - referencing an element id that popup.html does not actually contain
 *     (getElementById returns null here, exactly like in Chrome)
 *   - using a binding before its declaration (temporal dead zone)
 *   - anything that throws during top-level init or first render
 *
 * Run: node tests/popup-smoke.test.js
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const popupHtml = fs.readFileSync(path.join(root, "popup/popup.html"), "utf8");
const coreSrc = fs.readFileSync(path.join(root, "scripts/core.js"), "utf8");
const popupSrc = fs.readFileSync(path.join(root, "popup/popup.js"), "utf8");

/* Ids and classes that genuinely exist in the popup markup. */
const IDS = new Set([...popupHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const CLASSES = new Set(
  [...popupHtml.matchAll(/\bclass="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/))
);

/* The real <option> list for the mode <select>. */
const MODE_OPTIONS = [
  ...(/<select id="modeSelect">([\s\S]*?)<\/select>/.exec(popupHtml)?.[1] || "").matchAll(
    /value="([^"]+)"/g
  ),
].map((m) => ({ value: m[1], disabled: false }));

assert.ok(IDS.size > 10, "failed to parse ids out of popup.html");
assert.ok(MODE_OPTIONS.length >= 3, "failed to parse mode options out of popup.html");

function makeElement(id) {
  const listeners = {};
  const el = {
    id,
    value: "",
    max: 1000,
    min: 0,
    checked: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    title: "",
    href: "",
    target: "",
    rel: "",
    style: {},
    options: id === "modeSelect" ? MODE_OPTIONS.map((o) => ({ ...o })) : [],
    classList: {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      contains(c) { return this._set.has(c); },
      toggle(c, force) {
        const on = force === undefined ? !this._set.has(c) : !!force;
        if (on) this._set.add(c);
        else this._set.delete(c);
        return on;
      },
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    removeAttribute() {},
    setAttribute() {},
    getAttribute() { return null; },
    querySelector() { return null; },
    appendChild() {},
    remove() {},
    dispatch(type, event) {
      return Promise.all((listeners[type] || []).map((fn) => fn(event || {})));
    },
    listenerCount(type) {
      return (listeners[type] || []).length;
    },
  };
  return el;
}

function buildContext(billing, opts = {}) {
  const syncExtra = opts.syncExtra || {};
  const localAnalytics = opts.localAnalytics || { events: {}, pdfAppliesByDay: {} };
  const elements = new Map();
  const sentMessages = [];
  const syncWrites = [];
  const tabsUpdated = [];
  const tabsCreated = [];
  const getById = (id) => {
    if (!IDS.has(id)) return null; // mirrors Chrome exactly
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  const documentStub = {
    getElementById: getById,
    querySelector(selector) {
      const cls = selector.replace(/^\./, "");
      return CLASSES.has(cls) ? makeElement(cls) : null;
    },
    createElement: () => makeElement("created"),
    body: makeElement("body"),
    addEventListener() {},
  };

  const windowListeners = {};
  const chromeStub = {
    runtime: {
      id: "abcdefghijklmnopabcdefghijklmnop",
      lastError: null,
      getManifest: () => ({ version: "2.2.0" }),
      getURL: (p) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${p}`,
      sendMessage: (msg, cb) => {
        sentMessages.push(msg);
        if (typeof cb === "function") cb({ ok: true });
      },
    },
    storage: {
      sync: {
        get: (_keys, cb) => cb({ ...(billing ? { billing } : {}), ...syncExtra }),
        set: (items, cb) => {
          syncWrites.push(items);
          if (cb) cb();
        },
      },
      local: {
        get: (_keys, cb) => cb({ analytics: localAnalytics }),
        set: (_items, cb) => { if (cb) cb(); },
      },
    },
    tabs: {
      query: () => Promise.resolve([{ id: 1, url: "https://example.com/paper.pdf" }]),
      create: (opts) => { tabsCreated.push(opts); return Promise.resolve({}); },
      update: (tabId, opts) => { tabsUpdated.push({ tabId, opts }); return Promise.resolve({}); },
    },
    scripting: {
      executeScript: () => Promise.resolve([{ result: { width: 1200, height: 800 } }]),
    },
    commands: {
      getAll: (cb) => cb(opts.commands || [{ name: "run-dark-mode", shortcut: "Ctrl+Shift+1" }]),
    },
    extension: {
      isAllowedFileSchemeAccess: (cb) => cb(true),
    },
    action: { openPopup: () => Promise.resolve() },
  };

  const context = {
    document: documentStub,
    chrome: chromeStub,
    console,
    setTimeout,
    clearTimeout,
    URL,
    Promise,
    Math,
    Number,
    Array,
    Object,
    JSON,
    String,
    Boolean,
    Date,
    window: {
      addEventListener: (type, fn) => {
        (windowListeners[type] = windowListeners[type] || []).push(fn);
      },
      open: () => {},
    },
  };
  if (opts.navigator) context.navigator = opts.navigator;
  if (opts.systemDark !== undefined) {
    context.window.matchMedia = (query) => ({
      matches: query === "(prefers-color-scheme: dark)" && opts.systemDark === true,
      addEventListener() {},
      removeEventListener() {},
    });
  }
  context.globalThis = context;
  context.window.document = documentStub;

  return { context, getById, windowListeners, sentMessages, syncWrites, tabsUpdated, tabsCreated };
}

async function run(billing, label, opts = {}) {
  const { context, getById, windowListeners, sentMessages, syncWrites, tabsUpdated, tabsCreated } =
    buildContext(billing, opts);
  vm.createContext(context);

  new vm.Script(coreSrc, { filename: "scripts/core.js" }).runInContext(context);
  assert.ok(context.PDFDarkModeCore, `core did not attach to globalThis (${label})`);

  new vm.Script(popupSrc, { filename: "popup/popup.js" }).runInContext(context);

  // Let initializePopup's promise chain settle.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  // DOMContentLoaded handler must not blow up either.
  (windowListeners.DOMContentLoaded || []).forEach((fn) => fn());

  return { context, getById, sentMessages, syncWrites, tabsUpdated, tabsCreated };
}

async function main() {
  /* ------------------------------------------------------------ free user */

  {
    const { getById } = await run(null, "free");

    const toggle = getById("toggle");
    assert.ok(toggle.listenerCount("click") > 0, "toggle must be wired up");
    assert.equal(
      getById("toggleStateLabel").textContent,
      "Dark mode on",
      "toggle should default to on"
    );
    assert.equal(
      getById("shortcutHint").textContent,
      "Ctrl + Shift + 1",
      "shortcut hint must come from the commands API, not a hardcoded Mac string"
    );
    assert.equal(getById("planLabel").textContent, "Plan: Free");

    const modes = getById("modeSelect").options;
    assert.equal(modes.find((o) => o.value === "dark").disabled, false, "dark stays available");
    assert.equal(modes.find((o) => o.value === "sepia").disabled, true, "sepia is Pro");
    assert.equal(modes.find((o) => o.value === "amoled").disabled, true, "amoled is Pro");

    assert.equal(
      getById("subscribeBtn").classList.contains("hidden"),
      false,
      "free users should see the upgrade button"
    );
    assert.equal(
      getById("allowCurrentSiteBtn").disabled,
      true,
      "site rules are gated for free users"
    );
    assert.equal(
      getById("replaceTabToggle").checked,
      false,
      "replace original tab toggle defaults to unchecked"
    );
  }

  /* ------------------------------------------------------------- pro user */

  {
    const { getById } = await run(
      { status: "active", plan: "lifetime", licenseKey: "AAAA-BBBB" },
      "pro"
    );

    assert.equal(getById("planLabel").textContent, "Plan: Lifetime");

    const modes = getById("modeSelect").options;
    assert.equal(modes.find((o) => o.value === "sepia").disabled, false, "sepia unlocked for Pro");
    assert.equal(modes.find((o) => o.value === "amoled").disabled, false, "amoled unlocked for Pro");

    assert.equal(
      getById("subscribeBtn").classList.contains("hidden"),
      true,
      "Pro users should not be shown the upgrade button"
    );
    assert.equal(
      getById("allowCurrentSiteBtn").disabled,
      false,
      "site rules are available to Pro"
    );
  }

  /* --------------------------------------- every id popup.js reaches for */

  {
    const referenced = [...popupSrc.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
    const missing = referenced.filter((id) => !IDS.has(id));
    assert.deepEqual(missing, [], `popup.js references ids absent from popup.html: ${missing}`);
  }

  /* --------------------------------------- activation tags the browser */

  {
    // The stub has no navigator, so detection degrades to unknown-unknown —
    // the assertion is the format contract, not the value.
    const { getById, sentMessages } = await run(null, "free-activate");
    getById("licenseKeyInput").value = "AAAA-BBBB-CCCC-DDDD";
    await getById("activateLicenseBtn").dispatch("click");
    await new Promise((resolve) => setTimeout(resolve, 50));

    const activation = sentMessages.find((m) => m?.type === "license-activate");
    assert.ok(activation, "activate must send a license-activate message");
    assert.match(
      activation.browser || "",
      /^[a-z]+-[a-z]+$/,
      "activation must carry a family-os browser tag"
    );
  }

  /* --------------------------------------- replace original tab toggle */

  {
    const { getById, syncWrites, tabsUpdated, sentMessages } = await run(null, "replace-tab-toggle");
    const toggle = getById("replaceTabToggle");
    assert.equal(toggle.checked, false, "starts false");
    toggle.checked = true;
    await toggle.dispatch("change");
    assert.ok(
      syncWrites.some((w) => w.replaceOriginalTab === true),
      "checking toggle persists replaceOriginalTab: true"
    );

    const fullDarkBtn = getById("fullDarkBtn");
    await fullDarkBtn.dispatch("click");
    assert.equal(tabsUpdated.length, 1, "clicking fullDarkBtn in replace mode must update current tab");
    assert.equal(tabsUpdated[0].tabId, 1);
    assert.ok(tabsUpdated[0].opts.url.includes("viewer/viewer.html"));
  }

  {
    const { getById, sentMessages, tabsUpdated } = await run(null, "new-tab-mode");
    const fullDarkBtn = getById("fullDarkBtn");
    await fullDarkBtn.dispatch("click");
    assert.equal(tabsUpdated.length, 0, "must not update tab when replaceOriginalTab is false");
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].type, "open-viewer");
    assert.equal(sentMessages[0].replaceTab, false);
  }

  /* --------------------------------------- review nudge behaviour */

  {
    // Fresh profile: installed 0 days ago, 0 applies. Nudge must stay hidden.
    const { getById } = await run(null, "review-new-user");
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      getById("reviewNudge").classList.contains("hidden"),
      true,
      "fresh installs must not see the review nudge"
    );
  }

  {
    // Established reader: installed 8 days ago, 6 confirmed PDF applies.
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const { getById } = await run(
      null,
      "review-eligible",
      {
        syncExtra: {
          reviewNudge: { installedAt: eightDaysAgo, dismissed: false, rated: false, snoozedUntil: 0 },
        },
        localAnalytics: { events: { pdfApplies: 6 }, pdfAppliesByDay: {} },
      }
    );
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(
      getById("reviewNudge").classList.contains("hidden"),
      false,
      "established readers should see the review nudge"
    );

    // Dismissing hides the card without throwing.
    await getById("reviewNeverBtn").dispatch("click");
    assert.equal(
      getById("reviewNudge").classList.contains("hidden"),
      true,
      "dismissing must hide the review nudge"
    );
  }

  {
    // Dismissed readers never see it again, however active they are.
    const eightDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const { getById } = await run(
      null,
      "review-dismissed",
      {
        syncExtra: {
          reviewNudge: { installedAt: eightDaysAgo, dismissed: true, rated: false, snoozedUntil: 0 },
        },
        localAnalytics: { events: { pdfApplies: 60 }, pdfAppliesByDay: {} },
      }
    );
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      getById("reviewNudge").classList.contains("hidden"),
      true,
      "dismissed readers must not see the review nudge"
    );
  }

  /* ------------------------------------------------------- shortcut hint */

  const clickEvent = () => {
    const ev = { prevented: false, stopped: false };
    ev.preventDefault = () => { ev.prevented = true; };
    ev.stopPropagation = () => { ev.stopped = true; };
    return ev;
  };

  {
    // Shortcut bound: the hint is plain text and clicks fall through to the toggle.
    const { getById, tabsCreated } = await run(null, "shortcut-bound");
    const hint = getById("shortcutHint");
    assert.equal(hint.classList.contains("is-unset"), false);
    const ev = clickEvent();
    await hint.dispatch("click", ev);
    assert.equal(ev.stopped, false, "a bound hint must not swallow the toggle click");
    assert.equal(tabsCreated.length, 0);
  }

  {
    // No shortcut (key taken by another extension): the hint opens the shortcuts page.
    const { getById, tabsCreated } = await run(null, "shortcut-unset", {
      commands: [{ name: "run-dark-mode", shortcut: "" }],
    });
    const hint = getById("shortcutHint");
    assert.equal(hint.textContent, "No shortcut set");
    assert.equal(hint.classList.contains("is-unset"), true);
    const ev = clickEvent();
    await hint.dispatch("click", ev);
    assert.equal(ev.stopped, true, "clicking the unset hint must not also toggle dark mode");
    assert.deepEqual(tabsCreated.map((t) => t.url), ["chrome://extensions/shortcuts"]);
  }

  {
    // Edge gets its own shortcuts page.
    const { getById, tabsCreated } = await run(null, "shortcut-unset-edge", {
      commands: [{ name: "run-dark-mode", shortcut: "" }],
      navigator: {
        userAgentData: { brands: [{ brand: "Microsoft Edge" }, { brand: "Chromium" }] },
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Edg/140.0",
      },
    });
    await getById("shortcutHint").dispatch("click", clickEvent());
    assert.deepEqual(tabsCreated.map((t) => t.url), ["edge://extensions/shortcuts"]);
  }

  /* -------------------------------------------------- follow system theme */

  {
    // Following a dark system: on, even though the stored switch is off.
    const { getById, syncWrites } = await run(null, "follow-dark", {
      syncExtra: { active: false, followSystemTheme: true },
      systemDark: true,
    });
    assert.equal(getById("followSystemToggle").checked, true);
    assert.equal(getById("toggleStateLabel").textContent, "Dark mode on · system");

    // Switching by hand leaves follow mode, in a single write.
    await getById("toggle").dispatch("click");
    assert.equal(getById("toggleStateLabel").textContent, "Dark mode off");
    assert.equal(getById("followSystemToggle").checked, false);
    assert.ok(
      syncWrites.some((w) => w.followSystemTheme === false && w.active === false),
      "manual toggle must save followSystemTheme:false and the new state together"
    );
  }

  {
    // Turning follow mode on and off from the Essential tab.
    const { getById, syncWrites } = await run(null, "follow-switch", {
      syncExtra: { active: true },
      systemDark: false,
    });
    const follow = getById("followSystemToggle");
    assert.equal(follow.checked, false, "off by default");
    assert.equal(getById("toggleStateLabel").textContent, "Dark mode on");

    follow.checked = true;
    await follow.dispatch("change");
    assert.ok(syncWrites.some((w) => w.followSystemTheme === true));
    assert.equal(
      getById("toggleStateLabel").textContent,
      "Dark mode off · system",
      "a light system means dark mode off while following"
    );

    follow.checked = false;
    await follow.dispatch("change");
    assert.ok(
      syncWrites.some((w) => w.followSystemTheme === false && w.active === false),
      "leaving follow mode keeps what the user currently sees"
    );
    assert.equal(getById("toggleStateLabel").textContent, "Dark mode off");
  }

  console.log("popup-smoke: popup.js initialises cleanly for free and Pro, all ids resolve");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
