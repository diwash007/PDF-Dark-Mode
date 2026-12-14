/*
 * PDF Dark Mode — shared core.
 *
 * Loaded in three places, so it must stay dependency-free and side-effect-free:
 *   - the service worker, via importScripts("scripts/core.js")
 *   - the content script, injected as files: ["scripts/core.js", "scripts/invert.js"]
 *   - the popup, via <script src="../scripts/core.js"></script>
 *
 * The content script can be injected repeatedly into the same page, so this file
 * guards against redefinition and never mutates anything on load.
 *
 * Anything that decides WHETHER to darken, or WHAT the overlay looks like, belongs
 * here. It used to live in three hand-maintained copies that had already drifted
 * apart (see tests/overlay-parity.test.js).
 */

(() => {
  if (globalThis.PDFDarkModeCore) {
    return;
  }

  const DARK_LAYER_ID = "darkDiv";
  const TINT_LAYER_ID = "tintDiv";

  const STRENGTH_MIN = 200;
  const STRENGTH_MAX = 255;
  const CONTRAST_MIN = 50;
  const CONTRAST_MAX = 130;

  // AMOLED forces a fully opaque blend and pushes contrast/brightness.
  const AMOLED_MIN_CONTRAST = 110;
  const AMOLED_BRIGHTNESS = 78;

  const SEPIA_TINT = "rgba(112, 66, 20, 0.2)";

  const EMPTY_AREA = { top: 0, right: 0, bottom: 0, left: 0 };

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function getHostnameFromUrl(url) {
    if (!url) return "";
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  }

  /*
   * Details page for this extension in Chrome, Brave and Edge (the
   * chrome:// scheme is aliased in all of them). Single source of truth for
   * every "open extension settings" entry point. NOTE: appending a #fragment
   * for the file-access toggle was tried and does nothing — chrome:// pages
   * are closed WebUI that ignore unknown fragments and forbid content
   * scripts — so this stays a plain details URL and our copy names the
   * "Allow access to file URLs" toggle explicitly instead.
   */
  function extensionDetailsUrl(extensionId) {
    if (!extensionId) return "chrome://extensions/";
    return `chrome://extensions/?id=${extensionId}`;
  }

  function defaultBilling() {
    return {
      plan: "free",
      status: "inactive",
      source: "free",
      licenseKey: "",
      instanceId: "",
      instanceName: "",
      lastValidatedAt: "",
      lastValidationAttemptAt: "",
      licenseStatus: "not_configured",
      errorMessage: "",
    };
  }

  function getEntitlement(billingState) {
    const billing = { ...defaultBilling(), ...(billingState || {}) };
    const isPro =
      billing.status === "active" &&
      (billing.plan === "pro" || billing.plan === "lifetime");
    const planName = isPro ? (billing.plan === "lifetime" ? "Lifetime" : "Pro") : "Free";
    return { isPro, planName, billing };
  }

  /* --------------------------------------------------------------- browser */

  const BROWSER_FAMILIES = [
    "chrome",
    "edge",
    "brave",
    "opera",
    "vivaldi",
    "firefox",
    "safari",
    "chromium",
    "unknown",
  ];

  const BROWSER_OSES = [
    "windows",
    "macos",
    "linux",
    "android",
    "ios",
    "chromeos",
    "unknown",
  ];

  /*
   * Coarse browser + OS detection for license instance labels (so Pro usage
   * can be split by browser in the license dashboard). Deliberately family +
   * OS only — never versions or raw UA strings. Pure and total: unknown
   * input yields "unknown-unknown", and only allowlisted tokens ever come
   * out, so the result is safe to embed in an instance name.
   *
   * @param {object} input { brands: [{brand}], userAgent: string, isBrave: boolean }
   * @returns {{family: string, os: string, tag: string}} tag is "family-os".
   */
  function detectBrowser(input) {
    const opts = input || {};
    const brands = Array.isArray(opts.brands) ? opts.brands : [];
    const userAgent = String(opts.userAgent || "");
    const brandNames = brands
      .map((entry) => String((entry && entry.brand) || "").toLowerCase())
      .filter(Boolean);

    let family = "";
    if (opts.isBrave === true || brandNames.includes("brave")) {
      family = "brave";
    } else if (brandNames.includes("microsoft edge") || brandNames.includes("edge")) {
      family = "edge";
    } else if (brandNames.includes("opera") || brandNames.includes("opr")) {
      family = "opera";
    } else if (brandNames.includes("vivaldi")) {
      family = "vivaldi";
    } else if (brandNames.length) {
      family = "chrome";
    } else if (/firefox\/|fxios\//i.test(userAgent)) {
      family = "firefox";
    } else if (/edg\//i.test(userAgent)) {
      family = "edge";
    } else if (/\bopr\/|opera/i.test(userAgent)) {
      family = "opera";
    } else if (/vivaldi\//i.test(userAgent)) {
      family = "vivaldi";
    } else if (/chrome\/|chromium\/|crios\//i.test(userAgent)) {
      family = "chrome";
    } else if (/version\/.*safari\//i.test(userAgent)) {
      family = "safari";
    } else if (/safari\//i.test(userAgent) && !/chrome/i.test(userAgent)) {
      family = "safari";
    }

    let os = "";
    if (/android/i.test(userAgent)) {
      os = "android";
    } else if (/iphone|ipad|ipod/i.test(userAgent)) {
      os = "ios";
    } else if (/windows|win32|win64/i.test(userAgent)) {
      os = "windows";
    } else if (/macintosh|mac os/i.test(userAgent)) {
      os = "macos";
    } else if (/cros/i.test(userAgent)) {
      os = "chromeos";
    } else if (/linux/i.test(userAgent)) {
      os = "linux";
    }

    if (!BROWSER_FAMILIES.includes(family)) family = "unknown";
    if (!BROWSER_OSES.includes(os)) os = "unknown";
    return { family, os, tag: `${family}-${os}` };
  }

  /*
   * Allowlisted browser tag ("family-os") or "" — the single gate before
   * anything browser-derived reaches the network or storage.
   */
  function sanitizeBrowserTag(value) {
    const tag = String(value || "").toLowerCase();
    if (!/^[a-z]+\-[a-z]+$/.test(tag)) return "";
    const [family, os] = tag.split("-");
    if (!BROWSER_FAMILIES.includes(family) || !BROWSER_OSES.includes(os)) return "";
    return tag;
  }

  /* ---------------------------------------------------------------- policy */

  function pathnameLooksLikePdf(pathname) {
    if (!pathname) return false;
    let decoded = pathname;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      /* keep the raw pathname if it isn't valid percent-encoding */
    }
    return /\.pdf$/i.test(decoded.trim());
  }

  function nestedUrlLooksLikePdf(value, base) {
    if (!value) return false;
    try {
      return pathnameLooksLikePdf(new URL(value, base).pathname);
    } catch {
      return pathnameLooksLikePdf(value.split(/[?#]/)[0]);
    }
  }

  /*
   * A URL we are confident points at an actual PDF document.
   *
   * Deliberately anchored to the END OF THE PATHNAME rather than "does .pdf appear
   * anywhere in the URL". The old test was /\.pdf($|[?#&])/ against the whole URL,
   * which matched things like
   *     https://www.google.com/search?q=annual+report.pdf&hl=en
   * and darkened ordinary web pages that merely mentioned a PDF.
   */
  function isDefinitePdfUrl(url) {
    if (!url) return false;

    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }

    if (pathnameLooksLikePdf(parsed.pathname)) {
      return true;
    }

    // Chrome's own viewer wrapper: chrome-extension://<id>/index.html?src=<pdf url>
    if (parsed.protocol === "chrome-extension:" && /\/index\.html$/i.test(parsed.pathname)) {
      if (nestedUrlLooksLikePdf(parsed.searchParams.get("src"), parsed.origin)) {
        return true;
      }
    }

    /*
     * pdf.js viewers: .../viewer.html?file=<pdf url> or #file=<pdf url>.
     *
     * Gated on the pathname looking like a viewer. A bare ?file=x.pdf is NOT enough —
     * plenty of sites use /download?file=report.pdf for an endpoint that returns an
     * HTML wrapper, and darkening those outright is the bug this whole change exists
     * to kill. Those fall through to the ambiguous path and need DOM proof.
     */
    if (/(^|\/)(web\/)?viewer\.html?$/i.test(parsed.pathname) || /\/pdf\.js\//i.test(parsed.pathname)) {
      if (nestedUrlLooksLikePdf(parsed.searchParams.get("file"), parsed.origin)) {
        return true;
      }

      const hashFile = /[#&]file=([^&]+)/i.exec(parsed.hash || "");
      if (hashFile) {
        let candidate = hashFile[1];
        try {
          candidate = decodeURIComponent(candidate);
        } catch {
          /* use the raw value */
        }
        if (nestedUrlLooksLikePdf(candidate, parsed.origin)) {
          return true;
        }
      }
    }

    return false;
  }

  /*
   * A URL that mentions a PDF but might not be one — typically a dynamic download
   * endpoint (?file=report.pdf) or a search page. We still inject on these, but the
   * content script refuses to paint unless it finds a real PDF embed in the DOM.
   */
  function isAmbiguousPdfUrl(url) {
    if (!url) return false;
    return /\.pdf($|[^a-z0-9])/i.test(url) || /%2Epdf/i.test(url);
  }

  /**
   * The single injection/darkening decision, shared by worker, popup and content script.
   *
   * Our own full-dark viewer (viewer/viewer.html) renders already-dark pages,
   * so it is never an injection target — otherwise the overlay would stack on
   * top of the viewer.
   *
   * @returns {{shouldInject: boolean, requiresPdfEmbed: boolean}}
   *   requiresPdfEmbed — inject the script, but only paint if the page really
   *   contains a PDF embed. Keeps dynamic PDF endpoints working without darkening
   *   every page whose URL happens to contain ".pdf".
   */
  function isViewerUrl(url) {
    return /\/viewer\/viewer\.html/i.test(url || "");
  }

  function buildPolicy(url, siteRules, entitlement) {
    const deny = { shouldInject: false, requiresPdfEmbed: false };
    if (!url) return deny;
    if (isViewerUrl(url)) return deny;

    const isPro = !!(entitlement && entitlement.isPro);
    const hostname = getHostnameFromUrl(url);
    const siteRule = isPro && hostname ? (siteRules || {})[hostname] : "";

    if (siteRule === "block") return deny;
    if (isDefinitePdfUrl(url)) return { shouldInject: true, requiresPdfEmbed: false };
    if (siteRule === "allow") return { shouldInject: true, requiresPdfEmbed: false };
    if (isAmbiguousPdfUrl(url)) return { shouldInject: true, requiresPdfEmbed: true };

    return deny;
  }

  /**
   * Final say on whether the overlay should be on screen right now.
   *
   * Split out as a pure function because the `active` flag used to be checked
   * only at injection time by the tab listener. The content script never looked
   * at it, so the keyboard shortcut wrote active:false and then immediately
   * repainted the overlay — the shortcut could not turn dark mode off.
   *
   * @param {object} input
   * @param {boolean} input.shouldInject    from buildPolicy
   * @param {boolean} input.requiresPdfEmbed from buildPolicy
   * @param {boolean} input.active          global on/off switch
   * @param {boolean} input.pageEnabled     per-page override from the floating dock
   * @param {boolean} input.isPdf           the page really is a PDF document
   */
  function shouldPaint(input) {
    const opts = input || {};
    if (!opts.shouldInject) return false;
    if (opts.active === false) return false;
    if (opts.pageEnabled === false) return false;
    if (opts.requiresPdfEmbed && !opts.isPdf) return false;
    return true;
  }

  /* ---------------------------------------------------------- system theme */

  /**
   * Is dark mode on? Normally the stored `active` switch. With "Follow system
   * theme" on, it is whatever the browser reports through prefers-color-scheme,
   * which follows the OS (e.g. Windows dark mode) unless the user forced the
   * browser itself to light or dark.
   *
   * @param {object} input
   * @param {boolean} input.active             stored global on/off switch
   * @param {boolean} input.followSystemTheme  "Follow system theme" setting
   * @param {boolean} input.systemDark         from systemPrefersDark()
   */
  function resolveActive(input) {
    const opts = input || {};
    if (opts.followSystemTheme === true) return opts.systemDark === true;
    return opts.active !== false;
  }

  /*
   * Does the browser prefer a dark color scheme? Needs a window: the service
   * worker has no matchMedia, so there it is always false — pages decide.
   */
  function systemPrefersDark(win) {
    const target = win || globalThis;
    try {
      return Boolean(
        target &&
          typeof target.matchMedia === "function" &&
          target.matchMedia("(prefers-color-scheme: dark)").matches
      );
    } catch {
      return false;
    }
  }

  /* --------------------------------------------------------------- overlay */

  function resolveMode(mode, isPro) {
    const requested = mode || "dark";
    if (!isPro && requested !== "dark") return "dark";
    if (requested !== "dark" && requested !== "sepia" && requested !== "amoled") return "dark";
    return requested;
  }

  function normalizeArea(area) {
    const source = area || EMPTY_AREA;
    const toPx = (value) => Math.max(0, Math.round(Number(value) || 0));
    return {
      top: toPx(source.top),
      right: toPx(source.right),
      bottom: toPx(source.bottom),
      left: toPx(source.left),
    };
  }

  /**
   * Build the inline styles for the overlay layers.
   *
   * The four insets fully determine a position:fixed box, so no width/height is
   * emitted. The previous implementation also set width: calc(100vw - ...), which
   * over-constrained the box (width wins, `right` is ignored) AND measured against
   * 100vw — which includes the scrollbar — so the overlay hung past the right edge.
   *
   * @returns {{dark: string, tint: string|null, mode: string, strength: number, contrast: number}}
   */
  function buildOverlayStyles(options) {
    const opts = options || {};
    const mode = resolveMode(opts.mode, opts.isPro !== false);
    const strength = clamp(Number(opts.strength) || STRENGTH_MAX, STRENGTH_MIN, STRENGTH_MAX);
    const contrast = clamp(Number(opts.contrast) || 100, CONTRAST_MIN, CONTRAST_MAX);
    const area = normalizeArea(opts.area);

    const blendStrengthHex =
      mode === "amoled" ? "ff" : strength.toString(16).padStart(2, "0");
    const contrastValue = mode === "amoled" ? Math.max(contrast, AMOLED_MIN_CONTRAST) : contrast;
    const brightnessValue = mode === "amoled" ? AMOLED_BRIGHTNESS : 100;

    const box =
      `position: fixed;` +
      `pointer-events: none;` +
      `top: ${area.top}px;` +
      `left: ${area.left}px;` +
      `right: ${area.right}px;` +
      `bottom: ${area.bottom}px;`;

    const dark =
      box +
      `background-color: #${blendStrengthHex}ffffff;` +
      `mix-blend-mode: difference;` +
      `z-index: 2147483646;` +
      `filter: contrast(${contrastValue}%) brightness(${brightnessValue}%);`;

    const tint =
      mode === "sepia"
        ? box +
          `background-color: ${SEPIA_TINT};` +
          `mix-blend-mode: multiply;` +
          `z-index: 2147483647;`
        : null;

    return { dark, tint, mode, strength, contrast };
  }

  /* ------------------------------------------------------------- DOM apply */

  function removeOverlay(doc) {
    const target = doc || globalThis.document;
    if (!target) return;
    [DARK_LAYER_ID, TINT_LAYER_ID].forEach((id) => {
      const node = target.getElementById(id);
      if (node) node.remove();
    });
  }

  function paintOverlay(styles, doc) {
    const target = doc || globalThis.document;
    if (!target || !target.body || !styles) return;

    removeOverlay(target);

    const darkLayer = target.createElement("div");
    darkLayer.id = DARK_LAYER_ID;
    darkLayer.setAttribute("style", styles.dark);
    target.body.appendChild(darkLayer);

    if (styles.tint) {
      const tintLayer = target.createElement("div");
      tintLayer.id = TINT_LAYER_ID;
      tintLayer.setAttribute("style", styles.tint);
      target.body.appendChild(tintLayer);
    }
  }

  /**
   * Is the page we are on actually a PDF?
   *
   * Content type first, and it has to be first. Chrome renders a top-level PDF
   * in a separate plugin process: the content script sees a document with an
   * EMPTY body and no <embed> whatsoever. An earlier version of this check
   * looked only for embed[type="application/pdf"], which therefore never
   * matched a real PDF and silently stopped darkening every document whose URL
   * carried .pdf in the query string rather than the path.
   *
   * The element check is still worth keeping for PDFs embedded inside an
   * ordinary HTML page, where contentType is text/html.
   */
  function isPdfDocument(doc) {
    const target = doc || globalThis.document;
    if (!target) return false;

    const contentType = String(target.contentType || "").toLowerCase();
    if (contentType === "application/pdf" || contentType === "application/x-pdf") {
      return true;
    }

    if (!target.querySelector) return false;

    return !!target.querySelector(
      // Native plugin viewers.
      'embed[type="application/pdf"], object[type="application/pdf"], ' +
        'embed[type="application/x-google-chrome-pdf"], iframe[src*=".pdf"], ' +
        // pdf.js renders pages into <canvas>, so there is no embed and the
        // content type is text/html. These are its standard container hooks —
        // without them, sites using a custom pdf.js viewer would stop darkening.
        "#viewerContainer, .pdfViewer, canvas.pdfPage"
    );
  }

  /* ------------------------------------------------------------- review */

  const REVIEW_URL = "https://pdf-dark.com/review";
  const REVIEW_MIN_INSTALLED_MS = 7 * 24 * 60 * 60 * 1000;
  const REVIEW_MIN_APPLIES = 5;
  const REVIEW_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

  function defaultReviewNudge() {
    return { installedAt: Date.now(), dismissed: false, rated: false, snoozedUntil: 0 };
  }

  function normalizeReviewNudge(stored) {
    return {
      ...defaultReviewNudge(),
      ...(stored || {}),
      installedAt: Number(stored?.installedAt) || Date.now(),
    };
  }

  function isReviewEligible(storedNudge, appliesCount, now = Date.now()) {
    const nudge = normalizeReviewNudge(storedNudge);
    if (nudge.dismissed || nudge.rated) return false;
    if (nudge.snoozedUntil && now < Number(nudge.snoozedUntil)) return false;
    if (now - nudge.installedAt < REVIEW_MIN_INSTALLED_MS) return false;
    const applies = Number(appliesCount) || 0;
    if (applies < REVIEW_MIN_APPLIES) return false;
    return true;
  }

  const api = {
    DARK_LAYER_ID,
    TINT_LAYER_ID,
    STRENGTH_MIN,
    STRENGTH_MAX,
    CONTRAST_MIN,
    CONTRAST_MAX,
    clamp,
    getHostnameFromUrl,
    extensionDetailsUrl,
    detectBrowser,
    sanitizeBrowserTag,
    defaultBilling,
    getEntitlement,
    isViewerUrl,
    isDefinitePdfUrl,
    isAmbiguousPdfUrl,
    buildPolicy,
    shouldPaint,
    resolveActive,
    systemPrefersDark,
    resolveMode,
    normalizeArea,
    buildOverlayStyles,
    paintOverlay,
    removeOverlay,
    isPdfDocument,
    REVIEW_URL,
    REVIEW_MIN_INSTALLED_MS,
    REVIEW_MIN_APPLIES,
    REVIEW_SNOOZE_MS,
    defaultReviewNudge,
    normalizeReviewNudge,
    isReviewEligible,
  };

  globalThis.PDFDarkModeCore = api;

  // Node (tests) — harmless everywhere else.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
