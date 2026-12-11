/*
 * AWS Lambda license gateway for PDF Dark Mode
 * Runtime: Node.js 20+/22+ (ESM). The AWS SDK v3 is built into the runtime, so no packages to install.
 * Works behind a Lambda Function URL (and API Gateway HTTP API v2).
 *
 * Routes (the path only needs to END with /activate or /validate):
 *   POST /license/activate  { license_key, instance_name }
 *   POST /license/validate  { license_key, instance_id, instance_name? }
 *
 * Where the Creem API key comes from (first match wins):
 *   1. env CREEM_API_KEY                      (not recommended: visible in the console)
 *   2. SSM Parameter Store SecureString       (default name: /creem/api-key)
 *
 * Environment variables (all optional):
 *   CREEM_API_BASE         Default https://api.creem.io/v1/licenses
 *                          For testing: https://test-api.creem.io/v1/licenses
 *   CREEM_API_KEY_PARAM    SSM parameter name, default /creem/api-key
 *
 * Migrated Lemon Squeezy keys: the keys were imported into Creem with the same codes,
 * but the extension still holds the old Lemon Squeezy instance ID. When Creem doesn't
 * know an instance on /validate and the request carries an instance_name, the gateway
 * activates a fresh Creem instance (counts toward the activation limit) and returns its
 * instance_id; the extension stores it and validates against it from then on.
 *
 * IMPORTANT: Use EITHER the CORS headers in this file OR the Function URL's own CORS
 * setting, never both (duplicate Access-Control-Allow-Origin headers break browsers).
 * Leave the Function URL's CORS setting off when using this file.
 */

const CREEM_API_BASE = process.env.CREEM_API_BASE || "https://api.creem.io/v1/licenses";
const API_KEY_PARAM = process.env.CREEM_API_KEY_PARAM || "/creem/api-key";
// A migrated validate makes two sequential Creem calls; 2x this must stay under the
// extension's 15s request timeout. Keep the Lambda timeout at 20s.
const REQUEST_TIMEOUT_MS = 6000;

let ssm;
let cachedKey; // reused while the Lambda container stays warm

async function getApiKey() {
  if (process.env.CREEM_API_KEY) return process.env.CREEM_API_KEY;
  if (!cachedKey) {
    const { SSMClient, GetParameterCommand } = await import("@aws-sdk/client-ssm");
    ssm ||= new SSMClient({});
    const r = await ssm.send(new GetParameterCommand({ Name: API_KEY_PARAM, WithDecryption: true }));
    cachedKey = r.Parameter?.Value;
  }
  return cachedKey;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Content-Type": "application/json",
};

function json(statusCode, body) {
  return { statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) };
}

function getMethod(event) {
  return (event?.requestContext?.http?.method || event?.httpMethod || "GET").toUpperCase();
}

function getPath(event) {
  return event?.rawPath || event?.path || "/";
}

function parseBody(event) {
  if (!event?.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  return JSON.parse(raw);
}

async function fetchJson(url, options) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  return { ok: response.ok, status: response.status, data };
}

function errorText(data) {
  const m = data?.message ?? data?.error;
  return (Array.isArray(m) ? m.join(" ") : m) || "Creem request failed.";
}

async function callCreem(action, body, apiKey) {
  const payload =
    action === "activate"
      ? { key: body.license_key, instance_name: body.instance_name || "pdf-dark-mode" }
      : { key: body.license_key, instance_id: body.instance_id };

  const res = await fetchJson(`${CREEM_API_BASE}/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      console.error("Creem rejected our API key (status", res.status, ") - check the SSM parameter / CREEM_API_BASE");
      cachedKey = undefined; // force a fresh SSM read next time
    }
    return {
      ok: false,
      status: res.status,
      // 400/404 = Creem does not know this key or instance (a real "invalid license").
      // Anything else (401/403/429/5xx) = our config or Creem having trouble.
      unknownKey: res.status === 400 || res.status === 404,
      error: errorText(res.data),
    };
  }

  const licenseStatus = String(res.data?.status || "active");
  const instanceStatus = String(res.data?.instance?.status || "");
  const instanceId =
    res.data?.instance?.id ||
    res.data?.instance_id ||
    (Array.isArray(res.data?.instance) ? res.data.instance[0]?.id : "") ||
    body.instance_id ||
    "";

  // Creem license status: inactive | active | expired | disabled
  // Creem instance status: active | deactivated
  const valid =
    !/inactive|revoked|expired|disabled/i.test(licenseStatus) &&
    !/deactivated/i.test(instanceStatus);

  return {
    ok: true,
    valid,
    status: licenseStatus,
    instance_id: instanceId,
    // PDF Dark Mode only sells Lifetime Pro on Creem.
    variant_name: "lifetime",
    error: valid ? "" : "License key is inactive or revoked.",
  };
}

export async function handler(event) {
  const method = getMethod(event);
  if (method === "OPTIONS") return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  if (method !== "POST") return json(405, { error: "Method not allowed." });

  const path = getPath(event);
  const action = path.endsWith("/activate")
    ? "activate"
    : path.endsWith("/validate")
      ? "validate"
      : null;
  if (!action) return json(404, { error: "Not found." });

  let body;
  try {
    body = parseBody(event);
  } catch {
    return json(400, { error: "Invalid JSON body." });
  }

  const licenseKey = String(body?.license_key || "").trim();
  if (!licenseKey) return json(400, { error: "Missing license_key." });
  if (licenseKey.length > 200) return json(400, { error: "Invalid license_key." });

  const instanceName = String(body?.instance_name || "").slice(0, 100);
  const instanceId = String(body?.instance_id || "").trim();
  if (action === "validate" && !instanceId) {
    return json(400, { error: "Missing instance_id." });
  }
  if (instanceId.length > 200) return json(400, { error: "Invalid instance_id." });

  let creemKey;
  try {
    creemKey = await getApiKey();
  } catch (err) {
    console.error("Could not read the API key from SSM:", err.name);
  }
  if (!creemKey) return json(500, { error: "License gateway not configured." });

  const clean = { license_key: licenseKey, instance_name: instanceName, instance_id: instanceId };

  try {
    let result = await callCreem(action, clean, creemKey);

    // Migrated key with a pre-migration (Lemon Squeezy) instance ID: give it a Creem
    // instance. If the key itself is unknown, activate fails too and we report that.
    if (!result.ok && result.unknownKey && action === "validate" && instanceName) {
      result = await callCreem("activate", clean, creemKey);
    }

    if (result.ok) return json(200, result);

    if (result.unknownKey) {
      return json(result.status, { error: result.error || "License verification failed." });
    }

    // Our config or Creem is having problems. 502 lets the extension keep its cached state
    // instead of treating a real customer as invalid.
    return json(502, { error: "Upstream license service unavailable." });
  } catch (err) {
    console.error("License proxy error:", err.message);
    return json(502, { error: "Upstream license service unavailable." });
  }
}
