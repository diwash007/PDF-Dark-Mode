/*
 * Background service worker: tab events, keyboard command, licence lifecycle.
 *
 * Policy and entitlement logic lives in scripts/core.js so the worker, the popup
 * and the content script cannot drift apart.
 */

importScripts("scripts/core.js");

const core = globalThis.PDFDarkModeCore;

const ANALYTICS_RETENTION_DAYS = 35;
const LICENSE_API_BASE = "https://api.pdf-dark.com/license";
const VALIDATION_INTERVAL_HOURS = 24;
const LICENSE_REQUEST_TIMEOUT_MS = 15000;
const LICENSE_ALARM = "licenseValidation";

const CONTENT_SCRIPT_FILES = ["scripts/core.js", "scripts/invert.js"];

/* Settings that should re-render any open PDF when they change. */
const RENDER_KEYS = [
  "active",
  "strength",
  "contrast",
  "mode",
  "siteRules",
  "billing",
  "overlayAreaSettings",
  "siteOverlayAreas",
  "showDock",
  "followSystemTheme",
];

/*
 * Tab listeners skip injecting while dark mode is switched off. With "Follow
 * system theme" on, the worker cannot know (no prefers-color-scheme here), so
 * it always injects and the page decides.
 */
const SKIP_CHECK_KEYS = ["active", "followSystemTheme", "siteRules", "billing"];

function isSwitchedOff(active, followSystemTheme) {
  return active === false && followSystemTheme !== true;
}

const SYNC_DEFAULTS = {
  active: true,
  strength: 255,
  contrast: 100,
  mode: "dark",
  siteRules: {},
  showDock: true,
  // followSystemTheme is deliberately absent: missing means off, and a default
  // would cost every existing user a sync write.
  billing: core.defaultBilling(),
  // Review flywheel state. Backfilled as "installed now" for existing users so
  // they qualify on activity no earlier than 7 days later — never instantly.
  reviewNudge: defaultReviewNudge(),
};

function defaultReviewNudge() {
  return { installedAt: Date.now(), dismissed: false, rated: false, snoozedUntil: 0 };
}

ensureDefaults();
revalidateStoredLicenseIfNeeded();

/* ------------------------------------------------------------------ events */

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url && !core.isViewerUrl?.(changeInfo.url)) {
    cleanViewerSession(tabId);
  }

  if (changeInfo.status !== "complete" || !tab?.url || !tabId) return;

  updateFileAccessBadge(tabId, tab.url);

  chrome.storage.sync.get(SKIP_CHECK_KEYS, ({ active, followSystemTheme, siteRules, billing }) => {
    if (isSwitchedOff(active, followSystemTheme)) return;

    const policy = core.buildPolicy(tab.url, siteRules || {}, core.getEntitlement(billing));
    if (!policy.shouldInject) return;

    // Only count confirmed PDFs. Ambiguous URLs still get the script injected so
    // it can look for a real viewer, but they are not a reading session yet.
    if (!policy.requiresPdfEmbed) recordPdfApply();

    injectContentScript(tabId);
  });
});

chrome.tabs.onActivated.addListener(({ tabId } = {}) => {
  if (typeof tabId !== "number") return;
  chrome.tabs.get(tabId, (tab) => {
    if (chrome.runtime.lastError || !tab?.url) return;
    updateFileAccessBadge(tabId, tab.url);

    // If the tab is still loading (e.g. recovering from a Memory Saver discard),
    // onUpdated will handle script injection once the DOM is fully loaded.
    if (tab.status === "loading") return;

    chrome.storage.sync.get(SKIP_CHECK_KEYS, ({ active, followSystemTheme, siteRules, billing }) => {
      if (isSwitchedOff(active, followSystemTheme)) return;

      const policy = core.buildPolicy(tab.url, siteRules || {}, core.getEntitlement(billing));
      if (!policy.shouldInject) return;

      injectContentScript(tabId);
    });
  });
});

if (chrome.tabs.onRemoved?.addListener) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    cleanViewerSession(tabId);
  });
}

/*
 * Content scripts never run on file:// pages without file access (Chrome
 * refuses injection), so no on-page banner can warn about it. The toolbar
 * badge is the only in-browser signal: "!" while a file:// tab lacks
 * access, cleared otherwise. Best-effort — never throws, never blocks.
 */
function updateFileAccessBadge(tabId, url) {
  const clear = () => {
    try {
      chrome.action.setBadgeText({ text: "", tabId });
    } catch {
      /* badge unsupported — ignore */
    }
  };

  if (!/^file:\/\//i.test(url || "")) {
    clear();
    return;
  }

  let isAllowed = null;
  try {
    isAllowed = chrome.extension?.isAllowedFileSchemeAccess;
  } catch {
    isAllowed = null;
  }
  if (typeof isAllowed !== "function") return;

  try {
    isAllowed((allowed) => {
      try {
        if (allowed) {
          chrome.action.setBadgeText({ text: "", tabId });
          return;
        }
        chrome.action.setBadgeBackgroundColor({ color: "#b45309", tabId });
        chrome.action.setBadgeText({ text: "!", tabId });
      } catch {
        /* badge unsupported — ignore */
      }
    });
  } catch {
    /* ignore */
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  ensureDefaults();
  ensureLicenseAlarm();

  if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: "./instruction/index.html" });
    return;
  }

  if (details.reason === chrome.runtime.OnInstalledReason.UPDATE) {
    restoreActiveViewerSessions();
  }

  refreshOpenTabs();
});

chrome.runtime.onStartup.addListener(() => {
  ensureLicenseAlarm();
  revalidateStoredLicenseIfNeeded();
  refreshOpenTabs();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LICENSE_ALARM) revalidateStoredLicenseIfNeeded();
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "run-dark-mode") return;

  recordAnalyticsEvent("shortcutToggles");
  chrome.storage.sync.get(["active", "followSystemTheme"], ({ active, followSystemTheme }) => {
    if (followSystemTheme === true) {
      // Switching by hand leaves "Follow system theme". Flip what the user sees
      // now, which open pages reported as the system theme (see invert.js).
      chrome.storage.local.get("systemTheme", ({ systemTheme } = {}) => {
        const showingDark = core.resolveActive({
          followSystemTheme: true,
          systemDark: systemTheme === "dark",
        });
        chrome.storage.sync.set({ followSystemTheme: false, active: !showingDark });
      });
      return;
    }
    // active defaults to true, so an undefined value toggles to false.
    chrome.storage.sync.set({ active: active === false });
    // No explicit re-render here: the storage change below fans out to every tab,
    // and the content script honours `active`, so this now actually turns off.
  });
});

/*
 * Push setting changes to every open PDF, not just the active tab. Before this,
 * changing a setting with two PDFs open only updated the one the popup was over.
 */
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "sync") return;
  if (!Object.keys(changes).some((key) => RENDER_KEYS.includes(key))) return;
  refreshOpenTabs();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "record-pdf-apply") {
    recordPdfApply();
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "analytics-event" && message?.event) {
    recordAnalyticsEvent(message.event);
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "open-popup") {
    chrome.action
      .openPopup()
      .then(() => sendResponse({ ok: true }))
      .catch((error) =>
        sendResponse({ ok: false, error: error?.message || "Failed to open popup." })
      );
    return true;
  }

  if (message?.type === "open-popup-tab") {
    // Fallback when openPopup fails: the popup page works fine as a tab.
    chrome.tabs.create({ url: chrome.runtime.getURL("popup/popup.html") }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message || "Failed to open popup tab." });
        return;
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === "open-extension-settings") {
    // One-click path to the file-access toggle for surfaces that cannot use
    // window.open (content scripts) or already failed it (shield blockers).
    chrome.tabs.create({ url: core.extensionDetailsUrl(chrome.runtime.id) }, () => {
      if (chrome.runtime.lastError) {
        sendResponse({ ok: false, error: chrome.runtime.lastError.message || "Failed to open settings." });
        return;
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === "open-viewer") {
    // The on-page dock cannot open tabs itself (content scripts have no
    // chrome.tabs, and window.open trips shield/popup blockers), so it asks
    // here. The viewer validates the bytes and shows an error state for
    // non-PDF URLs, so this only sanity-checks the scheme.
    const pdfUrl = typeof message.pdfUrl === "string" ? message.pdfUrl : "";
    if (!/^(https?|file):\/\//i.test(pdfUrl)) {
      sendResponse({ ok: false, error: "Not a PDF URL." });
      return false;
    }
    const viewerUrl = chrome.runtime.getURL("viewer/viewer.html?pdf=" + encodeURIComponent(pdfUrl));

    (async () => {
      try {
        let targetTabId = (typeof message.tabId === "number" ? message.tabId : null) ?? sender?.tab?.id;
        if (!targetTabId && chrome.tabs?.query) {
          const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          targetTabId = tabs?.[0]?.id ?? null;
        }

        let shouldReplace = typeof message.replaceTab === "boolean" ? message.replaceTab : null;
        if (shouldReplace === null) {
          const syncState = await chrome.storage.sync.get(["replaceOriginalTab"]);
          shouldReplace = Boolean(syncState?.replaceOriginalTab);
        }

        if (shouldReplace && targetTabId) {
          // Send response immediately so port disconnect on tab navigation does not
          // cause an unhandled message port closed error in the caller.
          sendResponse({ ok: true });
          recordViewerSession(targetTabId, pdfUrl);
          chrome.tabs.update(targetTabId, { url: viewerUrl, active: true }, () => {
            if (chrome.runtime.lastError) {
              chrome.tabs.create({ url: viewerUrl, active: true }, (newTab) => {
                if (newTab?.id) recordViewerSession(newTab.id, pdfUrl);
              });
            }
          });
          return;
        }

        const createOpts = { url: viewerUrl, active: true };
        if (targetTabId && chrome.tabs?.get) {
          try {
            const targetTab = await new Promise((resolve) => {
              chrome.tabs.get(targetTabId, (tab) => {
                if (chrome.runtime.lastError || !tab) resolve(null);
                else resolve(tab);
              });
            });
            if (targetTab) {
              if (typeof targetTab.index === "number") createOpts.index = targetTab.index + 1;
              if (typeof targetTab.windowId === "number") createOpts.windowId = targetTab.windowId;
            }
          } catch {
            /* ignore */
          }
        }

        chrome.tabs.create(createOpts, (newTab) => {
          if (chrome.runtime.lastError) {
            chrome.tabs.create({ url: viewerUrl, active: true }, (fallbackTab) => {
              if (fallbackTab?.id) recordViewerSession(fallbackTab.id, pdfUrl);
            });
            sendResponse({ ok: true });
            return;
          }
          if (newTab?.id) {
            recordViewerSession(newTab.id, pdfUrl);
            if (typeof newTab.windowId === "number" && chrome.windows?.update) {
              try {
                chrome.windows.update(newTab.windowId, { focused: true });
              } catch {
                /* ignore */
              }
            }
          }
          sendResponse({ ok: true });
        });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || "Failed to open viewer." });
      }
    })();
    return true;
  }

  if (message?.type === "license-activate") {
    activateLicenseFlow(message.licenseKey, message.browser)
      .then(sendResponse)
      .catch((error) =>
        sendResponse({ ok: false, error: error?.message || "Failed to activate license." })
      );
    return true;
  }

  if (message?.type === "license-validate") {
    validateStoredLicenseFlow()
      .then(sendResponse)
      .catch((error) =>
        sendResponse({ ok: false, error: error?.message || "Failed to validate license." })
      );
    return true;
  }

  sendResponse({ ok: false, error: "Unsupported message type." });
  return false;
});

/* ---------------------------------------------------------------- injection */

function injectContentScript(tabId) {
  return chrome.scripting
    .executeScript({ target: { tabId }, files: CONTENT_SCRIPT_FILES })
    .catch(() => {
      /* Tab closed, navigated away, or a page we are not allowed to touch. */
    });
}

async function refreshOpenTabs() {
  const { siteRules, billing } = await chrome.storage.sync.get(["siteRules", "billing"]);
  const entitlement = core.getEntitlement(billing);

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }

  tabs.forEach((tab) => {
    if (!tab.id || !tab.url) return;
    if (!core.buildPolicy(tab.url, siteRules || {}, entitlement).shouldInject) return;
    injectContentScript(tab.id);
  });
}

/* ----------------------------------------------------------- viewer sessions */

function recordViewerSession(tabId, pdfUrl, page = 1) {
  if (!chrome.storage?.local || !tabId || !pdfUrl) return;
  const key = String(tabId);
  const save = (tabInfo) => {
    chrome.storage.local.get(["activeViewerSessions"], (res) => {
      const sessions = { ...(res?.activeViewerSessions || {}) };
      sessions[key] = {
        tabId: Number(tabId),
        pdfUrl,
        page,
        windowId: tabInfo?.windowId,
        index: tabInfo?.index,
        active: tabInfo?.active,
        updatedAt: Date.now(),
      };
      chrome.storage.local.set({ activeViewerSessions: sessions });
    });
  };

  if (chrome.tabs?.get) {
    try {
      chrome.tabs.get(Number(tabId), (tab) => {
        save(chrome.runtime.lastError ? null : tab);
      });
      return;
    } catch {
      /* ignore */
    }
  }
  save(null);
}

function cleanViewerSession(tabId) {
  if (!chrome.storage?.local || !tabId) return;
  const key = String(tabId);
  chrome.storage.local.get(["activeViewerSessions"], (res) => {
    if (res?.activeViewerSessions && res.activeViewerSessions[key]) {
      const next = { ...res.activeViewerSessions };
      delete next[key];
      chrome.storage.local.set({ activeViewerSessions: next });
    }
  });
}

async function restoreActiveViewerSessions() {
  if (!chrome.storage?.local) return;
  try {
    const { activeViewerSessions } = await chrome.storage.local.get(["activeViewerSessions"]);
    if (!activeViewerSessions || typeof activeViewerSessions !== "object") return;

    const entries = Object.entries(activeViewerSessions).filter(
      ([, s]) => s && typeof s.pdfUrl === "string" && s.pdfUrl.length > 0
    );

    for (const [key, session] of entries) {
      if (session.updatedAt && Date.now() - session.updatedAt > 24 * 60 * 60 * 1000) {
        continue;
      }
      const pageHash = session.page && session.page > 1 ? `#page=${session.page}` : "";
      const viewerUrl = chrome.runtime.getURL(
        "viewer/viewer.html?pdf=" + encodeURIComponent(session.pdfUrl) + pageHash
      );

      const numericTabId = Number(key);
      let existingTab = null;
      if (Number.isInteger(numericTabId) && chrome.tabs?.get) {
        existingTab = await new Promise((resolve) => {
          chrome.tabs.get(numericTabId, (tab) => {
            if (chrome.runtime.lastError || !tab) resolve(null);
            else resolve(tab);
          });
        });
      }

      // If the tab is still open in the browser, update it in-place so no duplicate
      // tab is created and it stays at its original tab bar location.
      const isViewerOrExtensionTab =
        existingTab &&
        (existingTab.url?.startsWith(chrome.runtime.getURL("")) ||
          existingTab.url?.startsWith("chrome-extension://") ||
          existingTab.url?.startsWith("chrome-error://") ||
          existingTab.url?.startsWith("about:") ||
          existingTab.url === session.pdfUrl);

      if (isViewerOrExtensionTab && chrome.tabs?.update) {
        chrome.tabs.update(existingTab.id, { url: viewerUrl });
        continue;
      }

      // If the tab was closed or gone, recreate it at its original index and window.
      if (chrome.tabs?.create) {
        const createOpts = { url: viewerUrl };
        if (typeof session.index === "number") createOpts.index = session.index;
        if (typeof session.windowId === "number") createOpts.windowId = session.windowId;
        if (typeof session.active === "boolean") createOpts.active = session.active;

        chrome.tabs.create(createOpts, (newTab) => {
          if (chrome.runtime.lastError) {
            chrome.tabs.create({ url: viewerUrl });
          } else if (newTab?.id) {
            recordViewerSession(newTab.id, session.pdfUrl, session.page);
          }
        });
      }
    }

    chrome.storage.local.set({ activeViewerSessions: {} });
  } catch (err) {
    console.error("PDF Dark Mode: failed to restore viewer sessions", err);
  }
}

/* ------------------------------------------------------------------ licence */

async function activateLicenseFlow(inputKey, browserTag) {
  const licenseKey = normalizeLicenseKey(inputKey);
  if (!licenseKey) {
    return { ok: false, error: "Please enter a valid license key." };
  }

  // Browser family + OS for the license instance label (Pro-by-browser
  // reporting). Re-validated here — never trust the sender — and falling
  // back to unknown-unknown keeps activation working when detection failed.
  const browser = core.sanitizeBrowserTag(browserTag) || "unknown-unknown";

  const billing = { ...core.defaultBilling(), ...((await getSyncValue("billing")) || {}) };
  const instanceName = billing.instanceName || generateInstanceName(browser);

  const activation = extractActivationData(
    await postLicenseRequest("activate", {
      license_key: licenseKey,
      instance_name: instanceName,
    })
  );

  if (!activation.ok) {
    const failedBilling = {
      ...billing,
      source: "license-gateway",
      plan: "free",
      status: "inactive",
      licenseKey,
      instanceName,
      browser,
      licenseStatus: "activation_failed",
      errorMessage: activation.error,
      lastValidatedAt: new Date().toISOString(),
    };
    await setSyncValue("billing", failedBilling);
    return { ok: false, error: activation.error, billing: failedBilling };
  }

  const instanceId = activation.instanceId || billing.instanceId;
  if (!instanceId) {
    return {
      ok: false,
      error: "License activated but no instance ID was returned by the license server.",
    };
  }

  const validation = extractValidationData(
    await postLicenseRequest("validate", {
      license_key: licenseKey,
      instance_id: instanceId,
    })
  );

  if (!validation.valid) {
    const invalidBilling = {
      ...billing,
      source: "license-gateway",
      plan: "free",
      status: "inactive",
      licenseKey,
      instanceId,
      instanceName,
      browser,
      licenseStatus: "invalid",
      errorMessage: validation.error,
      lastValidatedAt: new Date().toISOString(),
    };
    await setSyncValue("billing", invalidBilling);
    return { ok: false, error: validation.error, billing: invalidBilling };
  }

  const now = new Date().toISOString();
  const nextBilling = {
    ...billing,
    source: "license-gateway",
    status: "active",
    plan: resolvePlanFromValidation(validation),
    licenseKey,
    instanceId,
    instanceName,
    browser,
    licenseStatus: "valid",
    errorMessage: "",
    lastValidatedAt: now,
    lastValidationAttemptAt: now,
  };

  await setSyncValue("billing", nextBilling);
  return { ok: true, billing: nextBilling, message: "License activated successfully." };
}

async function validateStoredLicenseFlow() {
  const billing = { ...core.defaultBilling(), ...((await getSyncValue("billing")) || {}) };
  const attemptAt = new Date().toISOString();

  const licenseKey = normalizeLicenseKey(billing.licenseKey);
  if (!licenseKey) {
    return { ok: false, error: "No license key found. Enter and activate your key first." };
  }
  if (!billing.instanceId) {
    return { ok: false, error: "No license instance ID found. Activate the license again." };
  }

  await setSyncValue("billing", { ...billing, lastValidationAttemptAt: attemptAt });

  try {
    const validation = extractValidationData(
      await postLicenseRequest("validate", {
        license_key: licenseKey,
        instance_id: billing.instanceId,
        // Lets the gateway issue a Creem instance for installs that still hold a
        // pre-migration (Lemon Squeezy) instance ID.
        instance_name: billing.instanceName || generateInstanceName(billing.browser),
      })
    );

    const isValid = validation.valid;
    const nextBilling = {
      ...billing,
      instanceId: (isValid && validation.instanceId) || billing.instanceId,
      source: billing.source || "license-gateway",
      status: isValid ? "active" : "inactive",
      plan: isValid ? resolvePlanFromValidation(validation) : "free",
      licenseStatus: isValid ? "valid" : "invalid",
      errorMessage: isValid ? "" : validation.error,
      lastValidatedAt: new Date().toISOString(),
      lastValidationAttemptAt: attemptAt,
    };

    await setSyncValue("billing", nextBilling);

    return isValid
      ? { ok: true, message: "License is valid and active.", billing: nextBilling }
      : { ok: false, error: validation.error, billing: nextBilling };
  } catch (error) {
    await setSyncValue("billing", {
      ...billing,
      errorMessage: error?.message || "License validation failed.",
      lastValidationAttemptAt: attemptAt,
    });
    throw error;
  }
}

async function revalidateStoredLicenseIfNeeded() {
  const billing = { ...core.defaultBilling(), ...((await getSyncValue("billing")) || {}) };

  if (!billing.licenseKey || !billing.instanceId) return;

  // Lifetime licenses already activated are permanent: never revoke them on
  // background revalidation (protects buyers through the Creem migration).
  if (billing.status === "active" && billing.plan === "lifetime") return;

  const due =
    !billing.lastValidationAttemptAt ||
    isOlderThanHours(billing.lastValidationAttemptAt, VALIDATION_INTERVAL_HOURS);
  if (!due) return;

  try {
    await validateStoredLicenseFlow();
  } catch (error) {
    console.error("PDF Dark Mode: automatic license validation failed", error);

    // Only revoke when the license server explicitly rejected the licence. Network
    // failures, timeouts, and 5xx errors must never cost a paying user their Pro features.
    const message = error?.message || "";
    const isPermanent = /instance.*not found|license.*invalid|deactivated|revoked/i.test(message);
    if (!isPermanent) return;

    await setSyncValue("billing", {
      ...billing,
      plan: "free",
      status: "inactive",
      licenseStatus: "invalid",
      errorMessage: message,
      lastValidationAttemptAt: new Date().toISOString(),
    });
  }
}

function ensureLicenseAlarm() {
  chrome.alarms.get(LICENSE_ALARM, (alarm) => {
    if (!alarm) chrome.alarms.create(LICENSE_ALARM, { periodInMinutes: 360 });
  });
}

function isOlderThanHours(timestamp, hours) {
  const millis = Date.parse(timestamp);
  if (Number.isNaN(millis)) return true;
  return Date.now() - millis > hours * 60 * 60 * 1000;
}

async function postLicenseRequest(endpoint, payload) {
  let response;
  try {
    response = await fetch(`${LICENSE_API_BASE}/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      // Without this a hung request left the popup's Activate button disabled
      // forever, with no way back except closing and reopening it.
      signal: AbortSignal.timeout(LICENSE_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error("License server timed out. Check your connection and try again.");
    }
    throw new Error("Could not reach the license server. Check your connection and try again.");
  }

  const rawBody = await response.text();
  let data = {};
  if (rawBody) {
    try {
      data = JSON.parse(rawBody);
    } catch {
      throw new Error("License API returned an invalid response.");
    }
  }

  if (!response.ok) {
    throw new Error(extractErrorMessage(data, `License API request failed (${response.status}).`));
  }

  return data;
}

function extractActivationData(payload) {
  const instanceId =
    payload?.instance_id ||
    payload?.instance?.id ||
    payload?.data?.instance_id ||
    payload?.data?.id ||
    payload?.data?.instance?.id ||
    payload?.meta?.instance_id ||
    payload?.meta?.instance?.id ||
    "";

  if (!instanceId) {
    const message = extractErrorMessage(payload, "");
    return {
      ok: false,
      error:
        message ||
        "Could not determine license instance ID from activation response.",
    };
  }

  return { ok: true, instanceId };
}

function extractValidationData(payload) {
  const validFromPayload =
    payload?.valid ?? payload?.is_valid ?? payload?.data?.valid ?? payload?.meta?.valid;

  const licenseStatus =
    payload?.license_key?.status ||
    payload?.data?.license_key?.status ||
    payload?.data?.attributes?.license_key?.status ||
    payload?.status ||
    "";

  const valid =
    typeof validFromPayload === "boolean" ? validFromPayload : /active|valid/i.test(licenseStatus);

  return {
    valid,
    error: valid ? "" : extractErrorMessage(payload, "License key is invalid or inactive."),
    status: licenseStatus || (valid ? "active" : ""),
    variantName: extractVariantName(payload),
    instanceId: payload?.instance_id || "",
  };
}

function extractVariantName(payload) {
  return (
    payload?.variant_name ||
    payload?.meta?.variant_name ||
    payload?.data?.variant_name ||
    payload?.data?.attributes?.variant_name ||
    payload?.license_key?.variant_name ||
    payload?.data?.license_key?.variant_name ||
    ""
  );
}

function resolvePlanFromValidation(validation) {
  return /lifetime/i.test(validation?.variantName || "") ? "lifetime" : "pro";
}

function extractErrorMessage(payload, fallback) {
  const fromErrorList = Array.isArray(payload?.errors) ? payload.errors[0] : null;
  return (
    payload?.error ||
    payload?.message ||
    payload?.meta?.error ||
    fromErrorList?.detail ||
    fromErrorList?.title ||
    fallback
  );
}

function normalizeLicenseKey(value) {
  return (value || "").trim().toUpperCase();
}

function generateInstanceName(browserTag) {
  const browser = core.sanitizeBrowserTag(browserTag) || "unknown-unknown";
  return `pdf-dark-mode-${browser}-${crypto.randomUUID().split("-")[0]}`;
}

/* ---------------------------------------------------------------- storage */

function ensureDefaults() {
  const keys = Object.keys(SYNC_DEFAULTS);
  chrome.storage.sync.get(keys, (result) => {
    if (chrome.runtime.lastError) return;

    const missing = {};
    keys.forEach((key) => {
      if (typeof result[key] === "undefined") missing[key] = SYNC_DEFAULTS[key];
    });

    if (Object.keys(missing).length) chrome.storage.sync.set(missing);
  });

  chrome.storage.local.get("analytics", ({ analytics }) => {
    if (typeof analytics === "undefined") {
      chrome.storage.local.set({ analytics: { events: {}, pdfAppliesByDay: {} } });
    }
  });
}

function recordAnalyticsEvent(eventName) {
  chrome.storage.local.get("analytics", ({ analytics }) => {
    const data = analytics || { events: {}, pdfAppliesByDay: {} };
    data.events[eventName] = (data.events[eventName] || 0) + 1;
    chrome.storage.local.set({ analytics: data });
  });
}

function recordPdfApply() {
  chrome.storage.local.get("analytics", ({ analytics }) => {
    const data = analytics || { events: {}, pdfAppliesByDay: {} };
    const dayKey = new Date().toISOString().slice(0, 10);
    data.pdfAppliesByDay[dayKey] = (data.pdfAppliesByDay[dayKey] || 0) + 1;
    data.events.pdfApplies = (data.events.pdfApplies || 0) + 1;
    data.pdfAppliesByDay = pruneOldDays(data.pdfAppliesByDay);
    chrome.storage.local.set({ analytics: data });
  });
}

function pruneOldDays(pdfAppliesByDay) {
  const cutoff = Date.now() - ANALYTICS_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const retained = {};

  Object.entries(pdfAppliesByDay || {}).forEach(([day, value]) => {
    const timestamp = Date.parse(`${day}T00:00:00.000Z`);
    if (!Number.isNaN(timestamp) && timestamp >= cutoff) retained[day] = value;
  });

  return retained;
}

function getSyncValue(key) {
  return new Promise((resolve) => {
    chrome.storage.sync.get(key, (data) => resolve(data[key]));
  });
}

function setSyncValue(key, value) {
  return new Promise((resolve) => {
    chrome.storage.sync.set({ [key]: value }, () => resolve());
  });
}
