# AWS Lambda License Gateway (`api.pdf-dark.com`)

Zero-dependency Node.js 20/22 ESM handler (`license-proxy.mjs`) that proxies extension license requests to **Creem** (`api.creem.io`) so the Creem API key never ships in the public repository or the Chrome extension.

## Setup

1. Create an AWS Lambda function (Runtime: **Node.js 22.x**, Handler: `license-proxy.handler`, timeout **20s**) and upload `license-proxy.mjs`.
2. Store the Creem API key (`creem_...`, or `creem_test_...` for test mode) as an SSM Parameter Store **SecureString** named `/creem/api-key`, and give the Lambda role `ssm:GetParameter` on it (plus `kms:Decrypt` if you use a customer-managed key).
3. Optional environment variables:
   - `CREEM_API_KEY_PARAM`: a different SSM parameter name.
   - `CREEM_API_BASE`: `https://test-api.creem.io/v1/licenses` when testing with a `creem_test_` key.
   - `CREEM_API_KEY`: the key itself instead of SSM (not recommended: visible in the console).
4. Expose it with a Lambda Function URL or API Gateway HTTP API on `api.pdf-dark.com`:
   - `POST /license/activate`
   - `POST /license/validate`

   Leave the Function URL's own CORS setting **off**; the handler sends the CORS headers.

## Migrated Lemon Squeezy customers

Lemon Squeezy license keys are imported into Creem with the same codes, so they activate normally. Existing installs still hold their old Lemon Squeezy instance ID. On `/validate`, if Creem doesn't know that instance and the request includes `instance_name`, the gateway activates a new Creem instance (counts toward the 3-activation limit) and returns its `instance_id`, which the extension stores.

Only switch the extension to this gateway after the keys are imported into the **live** Creem store; un-imported keys are rejected.
