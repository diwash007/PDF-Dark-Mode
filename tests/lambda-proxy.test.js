#!/usr/bin/env node
/*
 * Lambda license gateway (lambda/license-proxy.mjs) with a stubbed Creem.
 * Uses env CREEM_API_KEY so the AWS SDK is never imported.
 */

const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

process.env.CREEM_API_KEY = "creem_test_dummy";
delete process.env.CREEM_API_BASE;

let routes = {};
const calls = [];
globalThis.fetch = async (url, init) => {
  const action = url.split("/").pop();
  const body = JSON.parse(init.body);
  calls.push({ url, action, body, headers: init.headers });
  const [status, data] = routes[action](body);
  return { ok: status < 400, status, text: async () => JSON.stringify(data) };
};

const ev = (p, body) => ({ rawPath: p, requestContext: { http: { method: "POST" } }, body: JSON.stringify(body) });
const out = (r) => ({ status: r.statusCode, body: JSON.parse(r.body || "{}") });

async function main() {
  const src = path.join(__dirname, "..", "lambda", "license-proxy.mjs");
  const { handler } = await import(pathToFileURL(src).href);

  // No Lemon Squeezy left in the gateway.
  const text = require("node:fs").readFileSync(src, "utf8");
  assert.ok(!/lemonsqueezy|LEMON/i.test(text.replace(/Lemon Squeezy/g, "")), "no Lemon Squeezy calls or env left");

  // activate -> Creem activate with x-api-key, top-level variant_name.
  routes = { activate: () => [200, { status: "active", instance: { id: "lki_1", status: "active" } }] };
  calls.length = 0;
  let r = out(await handler(ev("/license/activate", { license_key: "KEY-1", instance_name: "pdf-dark-mode-x" })));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.valid, r.body.instance_id, r.body.variant_name], [true, "lki_1", "lifetime"]);
  assert.equal(calls[0].url, "https://api.creem.io/v1/licenses/activate");
  assert.equal(calls[0].headers["x-api-key"], "creem_test_dummy");
  assert.deepEqual(calls[0].body, { key: "KEY-1", instance_name: "pdf-dark-mode-x" });

  // validate on a known instance -> single call.
  routes = { validate: () => [200, { status: "active", instance: { id: "lki_1", status: "active" } }] };
  calls.length = 0;
  r = out(await handler(ev("/license/validate", { license_key: "KEY-1", instance_id: "lki_1", instance_name: "n" })));
  assert.equal(r.body.valid, true);
  assert.equal(calls.length, 1);

  // Deactivated instance -> invalid, no re-activation.
  routes = { validate: () => [200, { status: "active", instance: { id: "lki_1", status: "deactivated" } }] };
  calls.length = 0;
  r = out(await handler(ev("/license/validate", { license_key: "KEY-1", instance_id: "lki_1", instance_name: "n" })));
  assert.equal(r.body.valid, false);
  assert.equal(calls.length, 1, "a deactivated instance must not be re-activated");

  // Legacy Lemon instance ID unknown to Creem -> activates a new Creem instance.
  routes = {
    validate: () => [404, { message: ["Instance not found"] }],
    activate: () => [200, { status: "active", instance: { id: "lki_new", status: "active" } }],
  };
  calls.length = 0;
  r = out(await handler(ev("/license/validate", { license_key: "KEY-1", instance_id: "ls-uuid", instance_name: "pdf-dark-mode-y" })));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.valid, r.body.instance_id], [true, "lki_new"]);
  assert.deepEqual(calls.map((c) => c.action), ["validate", "activate"]);
  assert.equal(calls[1].body.instance_name, "pdf-dark-mode-y");

  // Unknown instance without instance_name -> no activation, error passed through.
  calls.length = 0;
  r = out(await handler(ev("/license/validate", { license_key: "KEY-1", instance_id: "ls-uuid" })));
  assert.equal(r.status, 404);
  assert.equal(calls.length, 1);

  // Key unknown to Creem entirely -> activation also fails, 4xx returned.
  routes = { validate: () => [404, { message: ["Not found"] }], activate: () => [404, { message: ["License key not found"] }] };
  r = out(await handler(ev("/license/validate", { license_key: "NOPE", instance_id: "x", instance_name: "n" })));
  assert.equal(r.status, 404);
  assert.match(r.body.error, /not found/i);

  // Creem outage -> 502 so the extension keeps its cached state.
  routes = { validate: () => [503, { message: "down" }] };
  r = out(await handler(ev("/license/validate", { license_key: "KEY-1", instance_id: "lki_1", instance_name: "n" })));
  assert.equal(r.status, 502);

  // Input checks.
  assert.equal(out(await handler(ev("/license/validate", { license_key: "K" }))).status, 400);
  assert.equal(out(await handler(ev("/license/other", { license_key: "K" }))).status, 404);
  assert.equal((await handler({ requestContext: { http: { method: "OPTIONS" } } })).statusCode, 204);

  console.log("lambda-proxy: all checks passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
