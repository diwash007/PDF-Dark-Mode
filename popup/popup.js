const core = globalThis.PDFDarkModeCore;

// Aliased at the top: these are used during module initialisation below,
// so they must not sit in a temporal dead zone.
const getHostnameFromUrl = core.getHostnameFromUrl;
const getEntitlement = core.getEntitlement;
const defaultBilling = core.defaultBilling;
const clamp = core.clamp;


const PRICING_URL = "https://pdf-dark.com/#pricing";
const SUPPORT_URL = "https://pdf-dark.com/help.html";
const ENABLE_DEBUG_BILLING_TOOLS = false;
const EXTENSION_DETAILS_URL = core.extensionDetailsUrl(chrome.runtime.id);

const slider = document.getElementById("slider");
const toggle = document.getElementById("toggle");
const toggleStateLabel = document.getElementById("toggleStateLabel");
const shortcutHint = document.getElementById("shortcutHint");
const showDockToggle = document.getElementById("showDockToggle");
const followSystemToggle = document.getElementById("followSystemToggle");
const replaceTabToggle = document.getElementById("replaceTabToggle");
const fileAccessBanner = document.getElementById("fileAccessBanner");
const openFileAccessSettingsBtn = document.getElementById("openFileAccessSettingsBtn");
const contrastSlider = document.getElementById("contrastSlider");
const modeSelect = document.getElementById("modeSelect");
const currentHostLabel = document.getElementById("currentHostLabel");
const currentRuleLabel = document.getElementById("currentRuleLabel");
const allowCurrentSiteBtn = document.getElementById("allowCurrentSiteBtn");
const blockCurrentSiteBtn = document.getElementById("blockCurrentSiteBtn");
const clearCurrentSiteBtn = document.getElementById("clearCurrentSiteBtn");
const planLabel = document.getElementById("planLabel");
const subscribeBtn = document.getElementById("subscribeBtn");
const sustainNote = document.getElementById("sustainNote");
const fullDarkBtn = document.getElementById("fullDarkBtn");
const haveLicenseToggleBtn = document.getElementById("haveLicenseToggleBtn");
const licenseActivationPanel = document.getElementById("licenseActivationPanel");
const activateLicenseBtn = document.getElementById("activateLicenseBtn");
const licenseKeyInput = document.getElementById("licenseKeyInput");
const licenseStatus = document.getElementById("licenseStatus");
const debugBillingSection = document.getElementById("debugBillingSection");
const debugRevokeBtn = document.getElementById("debugRevokeBtn");
const siteRuleBox = document.querySelector(".site-rule-box");
const essentialTabBtn = document.getElementById("essentialTabBtn");
const advancedTabBtn = document.getElementById("advancedTabBtn");
const essentialTabPanel = document.getElementById("essentialTabPanel");
const advancedTabPanel = document.getElementById("advancedTabPanel");

// Overlay area elements
const topMarginSlider = document.getElementById("topMarginSlider");
const rightMarginSlider = document.getElementById("rightMarginSlider");
const bottomMarginSlider = document.getElementById("bottomMarginSlider");
const leftMarginSlider = document.getElementById("leftMarginSlider");
const topMarginValue = document.getElementById("topMarginValue");
const rightMarginValue = document.getElementById("rightMarginValue");
const bottomMarginValue = document.getElementById("bottomMarginValue");
const leftMarginValue = document.getElementById("leftMarginValue");
const resetAreaBtn = document.getElementById("resetAreaBtn");
const saveAreaBtn = document.getElementById("saveAreaBtn");
const areaStatus = document.getElementById("areaStatus");
const previewArea = document.getElementById("previewArea");
const overlayAreaBox = document.querySelector(".overlay-area-box");
const reviewNudge = document.getElementById("reviewNudge");
const reviewRateLink = document.getElementById("reviewRateLink");
const reviewLaterBtn = document.getElementById("reviewLaterBtn");
const reviewNeverBtn = document.getElementById("reviewNeverBtn");
const footerRateLink = document.getElementById("footerRateLink");

let activeState = true;
let followSystem = false;
let currentTab = null;
let currentHost = "";
let entitlement = { isPro: false, planName: "Free", billing: defaultBilling() };
let licensePanelOpen = false;
let overlayAreaCustomizations = { top: 0, right: 0, bottom: 0, left: 0 };
let siteSpecificAreaActive = false;
let activeTabId = "essential";
let overlayViewport = { width: 1000, height: 1000 };

initializePopup();
setActiveTab("essential");

slider.addEventListener("input", () => {
  applyPreviewFromControls();
});

slider.addEventListener("change", () => {
  persistSyncValue("strength", Number(slider.value));
});

contrastSlider.addEventListener("input", () => {
  applyPreviewFromControls();
});

contrastSlider.addEventListener("change", () => {
  persistSyncValue("contrast", Number(contrastSlider.value));
});

topMarginSlider.addEventListener("input", () => {
  applyOverlaySide("top", Number(topMarginSlider.value));
  updatePreviewArea();
  applyPreviewFromControls();
});

topMarginSlider.addEventListener("change", () => {
  if (entitlement.isPro && siteSpecificAreaActive) {
    saveAreaForCurrentSite();
  }
});

rightMarginSlider.addEventListener("input", () => {
  applyOverlaySide("right", Number(rightMarginSlider.value));
  updatePreviewArea();
  applyPreviewFromControls();
});

rightMarginSlider.addEventListener("change", () => {
  if (entitlement.isPro && siteSpecificAreaActive) {
    saveAreaForCurrentSite();
  }
});

bottomMarginSlider.addEventListener("input", () => {
  applyOverlaySide("bottom", Number(bottomMarginSlider.value));
  updatePreviewArea();
  applyPreviewFromControls();
});

bottomMarginSlider.addEventListener("change", () => {
  if (entitlement.isPro && siteSpecificAreaActive) {
    saveAreaForCurrentSite();
  }
});

leftMarginSlider.addEventListener("input", () => {
  applyOverlaySide("left", Number(leftMarginSlider.value));
  updatePreviewArea();
  applyPreviewFromControls();
});

leftMarginSlider.addEventListener("change", () => {
  if (entitlement.isPro && siteSpecificAreaActive) {
    saveAreaForCurrentSite();
  }
});

resetAreaBtn.addEventListener("click", async () => {
  overlayAreaCustomizations = { top: 0, right: 0, bottom: 0, left: 0 };
  topMarginSlider.value = 0;
  rightMarginSlider.value = 0;
  bottomMarginSlider.value = 0;
  leftMarginSlider.value = 0;
  topMarginValue.textContent = "0px";
  rightMarginValue.textContent = "0px";
  bottomMarginValue.textContent = "0px";
  leftMarginValue.textContent = "0px";
  
  if (entitlement.isPro && siteSpecificAreaActive) {
    await clearAreaForCurrentSite();
  }
  
  updatePreviewArea();
  applyPreviewFromControls();
});

saveAreaBtn.addEventListener("click", async () => {
  if (!entitlement.isPro || !currentHost) return;
  siteSpecificAreaActive = true;
  await saveAreaForCurrentSite();
  await loadAreaSettings();
  updateAreaUI();
  applyPreviewFromControls();
});

toggle.addEventListener("click", () => {
  activeState = !activeState;
  if (followSystem) {
    // Switching by hand leaves "Follow system theme".
    followSystem = false;
    if (followSystemToggle) followSystemToggle.checked = false;
    persistSyncValues({ followSystemTheme: false, active: activeState });
  } else {
    persistSyncValue("active", activeState);
  }
  renderToggleState();
  applyPreviewFromControls();
  sendAnalyticsEvent("iconToggles");
});

if (followSystemToggle) {
  followSystemToggle.addEventListener("change", () => {
    followSystem = followSystemToggle.checked;
    if (followSystem) {
      activeState = core.systemPrefersDark(window);
      rememberSystemTheme();
      persistSyncValue("followSystemTheme", true);
    } else {
      // Keep what the user sees now as the manual setting.
      persistSyncValues({ followSystemTheme: false, active: activeState });
    }
    renderToggleState();
    applyPreviewFromControls();
  });
}

/* The worker can't see prefers-color-scheme; the shortcut reads this instead. */
function rememberSystemTheme() {
  try {
    chrome.storage?.local?.set?.({
      systemTheme: core.systemPrefersDark(window) ? "dark" : "light",
    });
  } catch {
    /* best effort */
  }
}

showDockToggle.addEventListener("change", () => {
  persistSyncValue("showDock", showDockToggle.checked);
});

if (replaceTabToggle) {
  replaceTabToggle.addEventListener("change", () => {
    persistSyncValue("replaceOriginalTab", replaceTabToggle.checked);
  });
}

modeSelect.addEventListener("change", () => {
  const nextMode = enforceAllowedMode(modeSelect.value);
  modeSelect.value = nextMode;
  persistSyncValue("mode", nextMode);
  applyPreviewFromControls();
});

allowCurrentSiteBtn.addEventListener("click", async () => {
  if (!entitlement.isPro || !currentHost) return;
  await setSiteRule(currentHost, "allow");
  await refreshSiteRuleLabels();
  applyPreviewFromControls();
});

blockCurrentSiteBtn.addEventListener("click", async () => {
  if (!entitlement.isPro || !currentHost) return;
  await setSiteRule(currentHost, "block");
  await refreshSiteRuleLabels();
  applyPreviewFromControls();
});

clearCurrentSiteBtn.addEventListener("click", async () => {
  if (!entitlement.isPro || !currentHost) return;
  await clearSiteRule(currentHost);
  await refreshSiteRuleLabels();
  applyPreviewFromControls();
});

subscribeBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: PRICING_URL });
});

if (fullDarkBtn) {
  fullDarkBtn.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const pdf = (tab && tab.url) || (currentTab && currentTab.url) || "";
    if (!pdf) return;
    const tabId = tab?.id || currentTab?.id;
    const shouldReplace = Boolean(
      replaceTabToggle
        ? replaceTabToggle.checked
        : (await getSyncState(["replaceOriginalTab"])).replaceOriginalTab
    );
    const viewerUrl = chrome.runtime.getURL("viewer/viewer.html?pdf=" + encodeURIComponent(pdf));

    if (shouldReplace && tabId && chrome.tabs?.update) {
      try {
        await chrome.tabs.update(tabId, { url: viewerUrl, active: true });
        if (typeof window !== "undefined" && typeof window.close === "function") {
          window.close();
        }
        return;
      } catch (_err) {
        // Fall through to worker message fallback
      }
    }

    const openDirectly = () => {
      if (shouldReplace && tabId && chrome.tabs?.update) {
        chrome.tabs.update(tabId, { url: viewerUrl, active: true });
        if (typeof window !== "undefined" && typeof window.close === "function") {
          window.close();
        }
      } else {
        chrome.tabs.create({ url: viewerUrl, active: true }, (newTab) => {
          if (newTab?.id && chrome.tabs?.update) {
            try {
              chrome.tabs.update(newTab.id, { active: true });
            } catch {
              /* ignore */
            }
          }
        });
      }
    };
    const response = await sendRuntimeMessage({
      type: "open-viewer",
      pdfUrl: pdf,
      tabId,
      replaceTab: shouldReplace,
    });
    if (!response?.ok) openDirectly();
  });
}

openFileAccessSettingsBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: EXTENSION_DETAILS_URL });
});

haveLicenseToggleBtn.addEventListener("click", () => {
  licensePanelOpen = !licensePanelOpen;
  renderLicenseActivationPanel();
});

activateLicenseBtn.addEventListener("click", async () => {
  const licenseKey = normalizeLicenseKey(licenseKeyInput.value);
  if (!licenseKey) {
    renderLicenseStatus("Please enter a valid license key.", "error");
    return;
  }

  setBillingBusyState(true);
  renderLicenseStatus("Activating license...", "");
  const response = await sendRuntimeMessage({
    type: "license-activate",
    licenseKey,
    browser: (await detectBrowserTag()) || undefined,
  });
  setBillingBusyState(false);

  if (!response?.ok) {
    renderLicenseStatus(response?.error || "Activation failed.", "error");
    return;
  }

  entitlement = getEntitlement(response.billing);
  renderEntitlementUI();
  await refreshSiteRuleLabels();
  modeSelect.value = enforceAllowedMode(modeSelect.value);
  await persistSyncValue("mode", modeSelect.value);
  applyPreviewFromControls();
  renderLicenseStatus("License activated. Pro features are now enabled.", "success");
  licensePanelOpen = false;
  renderLicenseActivationPanel();
});

debugRevokeBtn.addEventListener("click", async () => {
  if (!ENABLE_DEBUG_BILLING_TOOLS) {
    return;
  }

  const revokedBilling = {
    ...entitlement.billing,
    plan: "free",
    status: "inactive",
    licenseStatus: "invalid",
    errorMessage: "Debug revoke applied locally.",
  };

  await persistSyncValue("billing", revokedBilling);
  entitlement = getEntitlement(revokedBilling);
  renderEntitlementUI();
  await refreshSiteRuleLabels();
  modeSelect.value = enforceAllowedMode(modeSelect.value);
  await persistSyncValue("mode", modeSelect.value);
  applyPreviewFromControls();
  renderLicenseActivationPanel();
  renderLicenseStatus("Debug revoke applied. Pro is now disabled locally.", "error");
});

essentialTabBtn.addEventListener("click", () => {
  setActiveTab("essential");
});

advancedTabBtn.addEventListener("click", () => {
  setActiveTab("advanced");
});

window.addEventListener("DOMContentLoaded", () => {
  const link = document.getElementById("supportLink");
  link.addEventListener("click", () => {
    chrome.tabs.create({
      url: SUPPORT_URL,
    });
  });
});

/*
 * State is conveyed by text and aria-pressed, not just colour. The old version
 * set style.color to lime or red, which is invisible to screen readers and hard
 * to read for red-green colour blindness.
 */
function renderToggleState() {
  toggle.setAttribute("aria-pressed", String(activeState));
  toggle.classList.toggle("is-on", activeState);
  toggle.classList.toggle("is-off", !activeState);
  if (toggleStateLabel) {
    const label = activeState ? "Dark mode on" : "Dark mode off";
    toggleStateLabel.textContent = followSystem ? `${label} · system` : label;
  }
  toggle.title = followSystem
    ? "Following your system theme. Click to switch dark mode by hand."
    : "";
}

/*
 * Show the shortcut the user actually has bound. This used to be hardcoded to
 * "Command + Shift + 1", which is wrong on Windows and Linux, and wrong for
 * anyone who rebound it in chrome://extensions/shortcuts.
 *
 * The browser only assigns the suggested key on install, and only if no other
 * extension holds it, so "No shortcut set" is common. In that state the hint
 * links to the browser's shortcuts page.
 */
function shortcutsPageUrl() {
  let brands = [];
  try {
    brands = globalThis.navigator?.userAgentData?.brands || [];
  } catch {
    brands = [];
  }
  const userAgent = globalThis.navigator?.userAgent || "";
  const { family } = core.detectBrowser({ brands, userAgent });
  return family === "edge" ? "edge://extensions/shortcuts" : "chrome://extensions/shortcuts";
}

if (shortcutHint) {
  // The hint sits inside the toggle button. Only take over the click when no
  // shortcut is set; otherwise it toggles dark mode like the rest of the button.
  shortcutHint.addEventListener("click", (event) => {
    if (!shortcutHint.classList.contains("is-unset")) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      Promise.resolve(chrome.tabs.create({ url: shortcutsPageUrl() })).catch(() => {});
    } catch {
      /* nothing else to fall back to */
    }
  });
}

function renderShortcutHint() {
  if (!shortcutHint || !chrome.commands?.getAll) return;

  chrome.commands.getAll((commands) => {
    if (chrome.runtime.lastError) return;

    const command = (commands || []).find((entry) => entry.name === "run-dark-mode");
    const binding = command?.shortcut;

    shortcutHint.textContent = binding
      ? binding.split("+").join(" + ")
      : "No shortcut set";
    shortcutHint.classList.toggle("is-unset", !binding);
    shortcutHint.title = binding
      ? "Keyboard shortcut for toggling dark mode"
      : "Click to set a keyboard shortcut";
  });
}

function loadVersionFromManifest() {
  const manifest = chrome.runtime.getManifest();
  const versionDisplay = document.getElementById("versionDisplay");
  if (versionDisplay && manifest.version) {
    versionDisplay.textContent = `v${manifest.version}`;
  }
}

function setActiveTab(tabId) {
  activeTabId = tabId === "advanced" ? "advanced" : "essential";
  const isEssential = activeTabId === "essential";

  essentialTabBtn.classList.toggle("active", isEssential);
  advancedTabBtn.classList.toggle("active", !isEssential);
  essentialTabBtn.setAttribute("aria-selected", String(isEssential));
  advancedTabBtn.setAttribute("aria-selected", String(!isEssential));
  essentialTabPanel.classList.toggle("active", isEssential);
  advancedTabPanel.classList.toggle("active", !isEssential);
}

async function initializePopup() {
  loadVersionFromManifest();
  renderShortcutHint();

  const syncState = await getSyncState([
    "strength",
    "contrast",
    "mode",
    "active",
    "billing",
    "overlayAreaSettings",
    "siteOverlayAreas",
    "showDock",
    "replaceOriginalTab",
    "reviewNudge",
    "followSystemTheme",
  ]);

  entitlement = getEntitlement(syncState.billing);

  slider.value = syncState.strength || 255;
  contrastSlider.value = syncState.contrast || 100;
  modeSelect.value = enforceAllowedMode(syncState.mode || "dark");
  followSystem = syncState.followSystemTheme === true;
  if (followSystemToggle) followSystemToggle.checked = followSystem;
  activeState = core.resolveActive({
    active: syncState.active,
    followSystemTheme: followSystem,
    systemDark: core.systemPrefersDark(window),
  });
  if (followSystem) rememberSystemTheme();
  showDockToggle.checked = syncState.showDock !== false;
  if (replaceTabToggle) replaceTabToggle.checked = Boolean(syncState.replaceOriginalTab);
  renderToggleState();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;
  currentHost = getHostnameFromUrl(currentTab?.url);
  await updateFileAccessBanner(currentTab?.url);

  await detectAndUpdateSliderMax(tab);
  await loadAreaSettings();

  renderEntitlementUI();
  updateAreaUI();
  await refreshSiteRuleLabels();
  updateFullDarkButton();
  renderLicenseActivationPanel();
  renderDebugBillingTools();

  if (syncState.mode !== modeSelect.value) {
    await persistSyncValue("mode", modeSelect.value);
  }

  renderLicenseStatus("", "");
  await maybeShowReviewNudge(syncState.reviewNudge);
}

async function detectAndUpdateSliderMax(tab) {
  if (!tab?.id) return;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        return {
          width: window.innerWidth,
          height: window.innerHeight,
        };
      },
    });

    if (results && results[0] && results[0].result) {
      const { width, height } = results[0].result;
      overlayViewport = {
        width: Math.max(0, Math.floor(width || 0)),
        height: Math.max(0, Math.floor(height || 0)),
      };
      syncOverlaySliderBounds();
    }
  } catch (error) {
    // If detection fails, keep the default max of 1000
    console.log("Could not detect viewport dimensions, using default max");
  }
}

/*
 * Live preview while the user drags a slider.
 *
 * The styles are computed here with the shared core, then handed to the page as
 * plain strings. The injected function is a dumb DOM setter on purpose — it used
 * to be a 70-line copy of the overlay renderer, which is exactly how the three
 * implementations drifted apart in the first place.
 *
 * Committed changes (the `change` event) additionally reach every other open PDF
 * via the worker's storage listener; this path only keeps the visible tab in sync
 * without spending a storage write per pixel of slider travel.
 */
async function applyPreviewFromControls() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || currentTab;

  const siteRules = (await getSyncState(["siteRules"])).siteRules || {};
  const policy = core.buildPolicy(currentTab?.url || "", siteRules, entitlement);

  if (!policy.shouldInject || !currentTab?.id) return;

  const styles = activeState
    ? core.buildOverlayStyles({
        mode: enforceAllowedMode(modeSelect.value),
        strength: Number(slider.value),
        contrast: Number(contrastSlider.value),
        area: overlayAreaCustomizations,
        isPro: entitlement.isPro,
      })
    : null;

  await chrome.scripting
    .executeScript({
      target: { tabId: currentTab.id },
      func: (payload) => {
        ["darkDiv", "tintDiv"].forEach((id) => {
          const node = document.getElementById(id);
          if (node) node.remove();
        });

        if (!payload || !document.body) return;

        const add = (id, style) => {
          const layer = document.createElement("div");
          layer.id = id;
          layer.setAttribute("style", style);
          document.body.appendChild(layer);
        };

        add("darkDiv", payload.dark);
        if (payload.tint) add("tintDiv", payload.tint);
      },
      args: [styles && { dark: styles.dark, tint: styles.tint }],
    })
    .catch(() => {
      /* Tab closed or navigated mid-drag. */
    });
}

function renderEntitlementUI() {
  planLabel.textContent = `Plan: ${entitlement.planName}`;
  planLabel.classList.remove("pro", "lifetime", "free");
  if (entitlement.isPro) {
    planLabel.classList.add(entitlement.billing.plan === "lifetime" ? "lifetime" : "pro");
  } else {
    planLabel.classList.add("free");
  }
  licenseKeyInput.value = entitlement.billing.licenseKey || "";

  // Keyed by value, not index — reordering the <option> list used to silently
  // gate the wrong modes.
  Array.from(modeSelect.options).forEach((option) => {
    option.disabled = option.value !== "dark" && !entitlement.isPro;
  });

  const controls = [
    allowCurrentSiteBtn,
    blockCurrentSiteBtn,
    clearCurrentSiteBtn,
  ];
  controls.forEach((element) => {
    element.disabled = !entitlement.isPro;
  });

  subscribeBtn.classList.toggle("hidden", entitlement.isPro);
  // No "Free" label: free users see the button, Pro users see their plan.
  planLabel.classList.toggle("hidden", !entitlement.isPro);
  if (sustainNote) sustainNote.classList.toggle("hidden", entitlement.isPro);

  siteRuleBox.classList.toggle("locked", !entitlement.isPro);
}

async function refreshSiteRuleLabels() {
  currentHost = getHostnameFromUrl(currentTab?.url);
  currentHostLabel.textContent = `Current site: ${currentHost || "n/a"}`;

  if (!entitlement.isPro) {
    currentRuleLabel.textContent = "Rule: Pro feature";
    return;
  }

  if (!currentHost) {
    currentRuleLabel.textContent = "Rule: default";
    return;
  }

  const siteRules = (await getSyncState(["siteRules"])).siteRules || {};
  const rule = siteRules[currentHost] || "default";
  currentRuleLabel.textContent = `Rule: ${rule}`;
}

async function updateFullDarkButton() {
  if (!fullDarkBtn) return;
  const siteRules = (await getSyncState(["siteRules"])).siteRules || {};
  const policy = core.buildPolicy(currentTab?.url || "", siteRules, entitlement);
  fullDarkBtn.disabled = !policy.shouldInject;
  fullDarkBtn.title = policy.shouldInject
    ? "Open this PDF in the full dark viewer"
    : "Open a PDF tab to use the full dark viewer";
}

function renderLicenseStatus(message, type) {
  licenseStatus.textContent = message || "";
  licenseStatus.classList.remove("error", "success");
  if (type === "error" || type === "success") {
    licenseStatus.classList.add(type);
  }
  licenseStatus.classList.toggle("hidden", !message);
}

function renderLicenseActivationPanel() {
  if (entitlement.isPro) {
    licenseActivationPanel.classList.add("hidden");
    haveLicenseToggleBtn.textContent = "License is active";
    haveLicenseToggleBtn.disabled = true;
    return;
  }

  haveLicenseToggleBtn.disabled = false;
  haveLicenseToggleBtn.textContent = licensePanelOpen
    ? "Hide activation form"
    : "Have a license? Activate here";
  licenseActivationPanel.classList.toggle("hidden", !licensePanelOpen);
}

function renderDebugBillingTools() {
  debugBillingSection.classList.toggle("hidden", !ENABLE_DEBUG_BILLING_TOOLS);
}

function setBillingBusyState(isBusy) {
  activateLicenseBtn.disabled = isBusy;
  subscribeBtn.disabled = isBusy;
  haveLicenseToggleBtn.disabled = isBusy || entitlement.isPro;
  debugRevokeBtn.disabled = isBusy || !ENABLE_DEBUG_BILLING_TOOLS;
}

function sendRuntimeMessage(message) {
  return new Promise((resolve) => {
    const send = (retry) => {
      chrome.runtime.sendMessage(message, (response) => {
        const runtimeError = chrome.runtime.lastError?.message;
        if (runtimeError) {
          if (retry && /message port closed before a response/i.test(runtimeError)) {
            setTimeout(() => send(false), 120);
            return;
          }
          resolve({ ok: false, error: runtimeError });
          return;
        }
        resolve(response || { ok: false, error: "No response from service worker." });
      });
    };

    send(true);
  });
}

function setSiteRule(host, rule) {
  return new Promise((resolve) => {
    chrome.storage.sync.get("siteRules", ({ siteRules }) => {
      const nextRules = { ...(siteRules || {}), [host]: rule };
      chrome.storage.sync.set({ siteRules: nextRules }, () => {
        if (chrome.runtime.lastError) {
          console.error("PDF Dark Mode: failed to save site rule", chrome.runtime.lastError);
        }
        resolve();
      });
    });
  });
}

function clearSiteRule(host) {
  return new Promise((resolve) => {
    chrome.storage.sync.get("siteRules", ({ siteRules }) => {
      const nextRules = { ...(siteRules || {}) };
      delete nextRules[host];
      chrome.storage.sync.set({ siteRules: nextRules }, () => {
        if (chrome.runtime.lastError) {
          console.error("PDF Dark Mode: failed to clear site rule", chrome.runtime.lastError);
        }
        resolve();
      });
    });
  });
}

function persistSyncValues(values) {
  return new Promise((resolve) => {
    chrome.storage.sync.set(values, () => {
      if (chrome.runtime.lastError) {
        console.error("PDF Dark Mode: failed to save settings", chrome.runtime.lastError);
      }
      resolve();
    });
  });
}

function persistSyncValue(key, value) {
  return new Promise((resolve) => {
    chrome.storage.sync.set({ [key]: value }, () => {
      if (chrome.runtime.lastError) {
        console.error("PDF Dark Mode: failed to save setting", chrome.runtime.lastError);
      }
      resolve();
    });
  });
}

function sendAnalyticsEvent(eventName) {
  chrome.runtime.sendMessage({ type: "analytics-event", event: eventName });
}

function getSyncState(keys) {
  return new Promise((resolve) => {
    chrome.storage.sync.get(keys, resolve);
  });
}

function normalizeLicenseKey(value) {
  return (value || "").trim().toUpperCase();
}

/*
 * Coarse browser + OS tag ("family-os") for the license instance label, so
 * Pro usage can be split by browser in the license dashboard. Best-effort and
 * time-boxed: a hung isBrave() must never wedge the Activate button (the
 * worker falls back to "unknown-unknown" anyway). Silent — disclosed in the
 * privacy policy instead of in-UI.
 */
function detectBrowserTag() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (isBrave) => {
      if (done) return;
      done = true;
      try {
        let brands = [];
        try {
          brands = globalThis.navigator?.userAgentData?.brands || [];
        } catch {
          brands = [];
        }
        const userAgent = globalThis.navigator?.userAgent || "";
        resolve(core.detectBrowser({ brands, userAgent, isBrave }).tag);
      } catch {
        resolve("unknown-unknown");
      }
    };

    setTimeout(() => finish(false), 1000);
    try {
      const brave = globalThis.navigator?.brave;
      if (brave && typeof brave.isBrave === "function") {
        Promise.resolve()
          .then(() => brave.isBrave())
          .then((result) => finish(result === true))
          .catch(() => finish(false));
        return;
      }
    } catch {
      /* fall through to finish(false) */
    }
    finish(false);
  });
}

function enforceAllowedMode(mode) {
  if (!entitlement.isPro && mode !== "dark") {
    return "dark";
  }
  return mode || "dark";
}

async function loadAreaSettings() {
  const syncState = await getSyncState(["overlayAreaSettings", "siteOverlayAreas"]);
  const globalSettings = syncState.overlayAreaSettings || { top: 0, right: 0, bottom: 0, left: 0 };
  const siteAreas = syncState.siteOverlayAreas || {};

  if (entitlement.isPro && currentHost && siteAreas[currentHost]) {
    overlayAreaCustomizations = siteAreas[currentHost];
    siteSpecificAreaActive = true;
  } else {
    overlayAreaCustomizations = globalSettings;
    siteSpecificAreaActive = false;
  }

  topMarginSlider.value = overlayAreaCustomizations.top || 0;
  rightMarginSlider.value = overlayAreaCustomizations.right || 0;
  bottomMarginSlider.value = overlayAreaCustomizations.bottom || 0;
  leftMarginSlider.value = overlayAreaCustomizations.left || 0;

  syncOverlaySliderBounds();
  updateMarginValues();
}

function updateMarginValues() {
  topMarginValue.textContent = `${topMarginSlider.value}px`;
  rightMarginValue.textContent = `${rightMarginSlider.value}px`;
  bottomMarginValue.textContent = `${bottomMarginSlider.value}px`;
  leftMarginValue.textContent = `${leftMarginSlider.value}px`;
}

function updatePreviewArea() {
  const widthMax = Number(overlayViewport.width) || 1000;
  const heightMax = Number(overlayViewport.height) || 1000;
  const topPercent = (overlayAreaCustomizations.top / heightMax) * 100;
  const rightPercent = (overlayAreaCustomizations.right / widthMax) * 100;
  const bottomPercent = (overlayAreaCustomizations.bottom / heightMax) * 100;
  const leftPercent = (overlayAreaCustomizations.left / widthMax) * 100;

  previewArea.style.top = `${topPercent}%`;
  previewArea.style.right = `${rightPercent}%`;
  previewArea.style.bottom = `${bottomPercent}%`;
  previewArea.style.left = `${leftPercent}%`;
}

function updateAreaUI() {
  syncOverlaySliderBounds();
  updateMarginValues();
  updatePreviewArea();

  saveAreaBtn.disabled = !entitlement.isPro;

  if (!entitlement.isPro) {
    areaStatus.textContent = "Using temporary customization (not saved)";
  } else if (siteSpecificAreaActive && currentHost) {
    areaStatus.textContent = `Site-specific area active for ${currentHost}`;
  } else {
    areaStatus.textContent = "Using global area settings";
  }
}

async function saveAreaForCurrentSite() {
  if (!entitlement.isPro || !currentHost) return;

  return new Promise((resolve) => {
    chrome.storage.sync.get("siteOverlayAreas", ({ siteOverlayAreas }) => {
      const nextAreas = {
        ...(siteOverlayAreas || {}),
        [currentHost]: overlayAreaCustomizations,
      };
      chrome.storage.sync.set({ siteOverlayAreas: nextAreas }, () => {
        if (chrome.runtime.lastError) {
          console.error("PDF Dark Mode: failed to save area for site", chrome.runtime.lastError);
        }
        resolve();
      });
    });
  });
}

function applyOverlaySide(side, rawValue) {
  const nextValue = Math.max(0, Number(rawValue) || 0);

  if (side === "left" || side === "right") {
    const limit = Math.max(0, overlayViewport.width);
    if (side === "left") {
      overlayAreaCustomizations.left = clamp(nextValue, 0, limit - overlayAreaCustomizations.right);
      leftMarginSlider.value = overlayAreaCustomizations.left;
    } else {
      overlayAreaCustomizations.right = clamp(nextValue, 0, limit - overlayAreaCustomizations.left);
      rightMarginSlider.value = overlayAreaCustomizations.right;
    }
  } else {
    const limit = Math.max(0, overlayViewport.height);
    if (side === "top") {
      overlayAreaCustomizations.top = clamp(nextValue, 0, limit - overlayAreaCustomizations.bottom);
      topMarginSlider.value = overlayAreaCustomizations.top;
    } else {
      overlayAreaCustomizations.bottom = clamp(nextValue, 0, limit - overlayAreaCustomizations.top);
      bottomMarginSlider.value = overlayAreaCustomizations.bottom;
    }
  }

  syncOverlaySliderBounds();
  updateMarginValues();
}

function syncOverlaySliderBounds() {
  const width = Math.max(0, Number(overlayViewport.width) || 1000);
  const height = Math.max(0, Number(overlayViewport.height) || 1000);

  leftMarginSlider.max = Math.max(0, width - Number(rightMarginSlider.value || 0));
  rightMarginSlider.max = Math.max(0, width - Number(leftMarginSlider.value || 0));
  topMarginSlider.max = Math.max(0, height - Number(bottomMarginSlider.value || 0));
  bottomMarginSlider.max = Math.max(0, height - Number(topMarginSlider.value || 0));

  leftMarginSlider.value = clamp(Number(leftMarginSlider.value || 0), 0, Number(leftMarginSlider.max));
  rightMarginSlider.value = clamp(Number(rightMarginSlider.value || 0), 0, Number(rightMarginSlider.max));
  topMarginSlider.value = clamp(Number(topMarginSlider.value || 0), 0, Number(topMarginSlider.max));
  bottomMarginSlider.value = clamp(Number(bottomMarginSlider.value || 0), 0, Number(bottomMarginSlider.max));

  overlayAreaCustomizations.left = Number(leftMarginSlider.value);
  overlayAreaCustomizations.right = Number(rightMarginSlider.value);
  overlayAreaCustomizations.top = Number(topMarginSlider.value);
  overlayAreaCustomizations.bottom = Number(bottomMarginSlider.value);
}

async function clearAreaForCurrentSite() {
  if (!entitlement.isPro || !currentHost) return;

  return new Promise((resolve) => {
    chrome.storage.sync.get("siteOverlayAreas", ({ siteOverlayAreas }) => {
      const nextAreas = { ...(siteOverlayAreas || {}) };
      delete nextAreas[currentHost];
      chrome.storage.sync.set({ siteOverlayAreas: nextAreas }, () => {
        if (chrome.runtime.lastError) {
          console.error("PDF Dark Mode: failed to clear area for site", chrome.runtime.lastError);
        }
        siteSpecificAreaActive = false;
        resolve();
      });
    });
  });
}

async function updateFileAccessBanner(tabUrl) {
  if (!fileAccessBanner || !openFileAccessSettingsBtn) return;

  const isFileUrl = /^file:\/\//i.test(tabUrl || "");
  if (!isFileUrl) {
    fileAccessBanner.classList.add("hidden");
    openFileAccessSettingsBtn.disabled = false;
    return;
  }

  const canAccess = await canAccessFileUrls();
  fileAccessBanner.classList.toggle("hidden", canAccess);
  openFileAccessSettingsBtn.disabled = false;
}

function canAccessFileUrls() {
  return new Promise((resolve) => {
    if (!chrome.extension?.isAllowedFileSchemeAccess) {
      resolve(false);
      return;
    }

    chrome.extension.isAllowedFileSchemeAccess((allowed) => {
      resolve(Boolean(allowed));
    });
  });
}

/*
 * Review flywheel: a gentle nudge asking established readers for a store
 * rating. Opt-in: links open only on click, dismissing is permanent, snoozing
 * lasts 14 days, and nothing is ever gated on rating. All usage counting stays
 * local (the existing analytics bucket) and shared via core.
 */
function getLocalAnalytics() {
  return new Promise((resolve) => {
    if (!chrome.storage?.local?.get) {
      resolve(null);
      return;
    }
    chrome.storage.local.get("analytics", (result) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(result?.analytics || null);
    });
  });
}

async function maybeShowReviewNudge(stored) {
  if (!reviewNudge) return;
  reviewNudge.classList.add("hidden");

  const analytics = await getLocalAnalytics();
  const applies = Number(analytics?.events?.pdfApplies) || 0;
  if (!core.isReviewEligible(stored, applies)) return;

  const nudge = core.normalizeReviewNudge(stored);
  reviewNudge.classList.remove("hidden");

  if (reviewRateLink) {
    reviewRateLink.addEventListener("click", () => {
      persistSyncValue("reviewNudge", { ...nudge, rated: true });
      reviewNudge.classList.add("hidden");
    });
  }
  if (reviewLaterBtn) {
    reviewLaterBtn.addEventListener("click", () => {
      persistSyncValue("reviewNudge", { ...nudge, snoozedUntil: Date.now() + core.REVIEW_SNOOZE_MS });
      reviewNudge.classList.add("hidden");
    });
  }
  if (reviewNeverBtn) {
    reviewNeverBtn.addEventListener("click", () => {
      persistSyncValue("reviewNudge", { ...nudge, dismissed: true });
      reviewNudge.classList.add("hidden");
    });
  }
}

if (footerRateLink) {
  footerRateLink.addEventListener("click", () => {
    chrome.storage.sync.get("reviewNudge", ({ reviewNudge: current }) => {
      const nudge = core.normalizeReviewNudge(current);
      persistSyncValue("reviewNudge", { ...nudge, rated: true });
      if (reviewNudge) reviewNudge.classList.add("hidden");
    });
  });
}
