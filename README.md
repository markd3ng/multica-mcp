# Multica Gateway (Multica-MCP)

An API-first, self-hosted, read-only gateway for [Multica](https://multica.ai), with optional remote MCP compatibility. Deploy to your own Cloudflare account to give trusted clients a scoped credential, compact responses and project snapshots without exposing the upstream PAT.

**Native first:** If your trusted client already supports the Multica API or official CLI, use those directly; no gateway or MCP is required. Use this gateway when you need a restricted downstream credential, bounded responses, a stable integration surface or MCP compatibility.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Skyline-Gazer/Multica-MCP)

**Experimental v0.3.0 — trusted single-user deployments only.** See [CI](https://github.com/Skyline-Gazer/Multica-MCP/actions/workflows/ci.yml) for build and mock test results. Live API and client interoperability still require qualification. OAuth and write tools are not implemented. This is an independent community project, not an official Multica or Cloudflare service.

## Architecture

```mermaid
flowchart TD
    A["HTTP clients / scripts / agent harness"]
    Z["MCP clients (optional)"]
    subgraph W["Your Cloudflare account"]
        R["REST /api/v1/* + OpenAPI"]
        B["Optional /mcp: Streamable HTTP"]
        C["Bearer authentication"]
        D["Read-only tools and project checks"]
        E["Multica REST client"]
        S["Worker Secrets: upstream PAT + client credential"]
        R --> C
        B --> C
        C --> D --> E
        S -. credentials .-> C
        S -. credentials .-> E
    end
    subgraph M["Multica Cloud — control plane"]
        F["REST API: projects / issues / comments / runs / usage"]
        G["Scheduler and task state"]
        F <--> G
    end
    H["Execution hosts — existing Multica daemons and AI runtimes"]
    A <-->|HTTPS REST| R
    Z <-->|HTTPS MCP| B
    E <-->|HTTPS GET| F
    G <-->|Task dispatch and status reports| H
```

The Worker is stateless and calls the Multica Cloud API directly. It does not run a scheduler, duplicate task state, invoke models, or connect to execution hosts. No KV, D1, R2 or Durable Objects are required.

## Quick deploy

1. Create a dedicated, expiring Multica personal access token in Settings. Obtain the workspace slug from its URL (or full workspace UUID), and the full project UUID from Multica (for example, via its CLI list commands; consult installed CLI help).
2. Generate a **separate** client credential with `openssl rand -hex 32`. Store both credentials in a password manager.
3. Click **Deploy to Cloudflare** above. Sign in, authorize repository creation/connection and select your Worker name. The deploy template declares four required secrets; enter the values in the setup form, not in Git. If the dashboard does not prompt for them, add them under the Worker's **Settings → Variables and Secrets** as secrets before completing/retrying deployment. Never use plaintext repository variables for credentials.
4. Accept the default deploy command (`npm run deploy`). When deployment succeeds, copy the actual HTTPS Worker URL ; use `/api/v1/projects` for REST or append `/mcp` for an MCP client.
5. Validate the endpoint and compare tool output to Multica before trusting it. The service rejects missing or invalid configuration and does not offer anonymous access.

| Configuration | Value |
| --- | --- |
| `MULTICA_PAT` | Dedicated Multica personal access token |
| `MULTICA_WORKSPACE_ID` | Allowed workspace slug or UUID |
| `MULTICA_PROJECT_ID` | Allowed project UUID |
| `MCP_ACCESS_TOKEN` | Independent 64-character random hexadecimal secret |

Cloudflare's deployment flow creates a repository in your own account. Keep your deployed configuration private. This template needs no paid-only storage binding, but usage remains subject to Workers plan limits and your Multica subscription.

## REST API (recommended gateway interface)

Use the gateway only when its scope and response controls are useful. The same independent client bearer credential works for both transports. The legacy secret name `MCP_ACCESS_TOKEN` is retained for compatibility.

```sh
# Export GATEWAY_URL and MCP_ACCESS_TOKEN privately first.
curl -fsS -H "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  "$GATEWAY_URL/api/v1/issues?limit=20&fields=id,identifier,title,status"
```

| GET endpoint | Purpose |
| --- | --- |
| /api/v1/projects | Allowed project |
| /api/v1/issues | Issue page |
| /api/v1/project-snapshot | One issue page and counts by status on that page |
| /api/v1/issues/{issue_id} | Issue detail |
| /api/v1/issues/{issue_id}/comments | Comments |
| /api/v1/issues/{issue_id}/runs | Run history |
| /api/v1/issues/{issue_id}/usage | Usage |
| /api/v1/issues/{issue_id}/active-task | Active tasks; compact `[]` when none |
| /api/v1/diagnostics | Authenticated local configuration checks (no upstream call) |
| /openapi.json | Authenticated OpenAPI 3.1 description |

REST defaults to `view=compact` (allowlisted scalar fields, strings capped at 1,000 characters). Use `fields=id,title,status` where those fields are allowed. `view=full` explicitly requests the redacted upstream response; it cannot be combined with `fields`. The snapshot is compact only and reports counts for the **returned page**, never project-wide totals. Unknown query parameters and duplicate keys are rejected. List endpoints accept limit 1–50 and offset 0–100,000. Upstream pagination semantics remain unverified. Compact projections may fail closed on unknown upstream response shapes. Full responses may contain sensitive data even after redaction. Use full view for complete long comments rather than treating compact previews as complete review evidence. The active-task `tasks` array is projected without collapsing multiple tasks; full view preserves the upstream envelope.

The OpenAPI document contains supported parameters and operation IDs; provide credentials through your client's secret store. The API does not support writes or arbitrary upstream proxying. REST calls avoid MCP tool discovery overhead, but actual model-token savings depend primarily on returned data and client behavior; no measured savings are claimed.

## Context-efficient delivery

All eight business endpoints accept independent parameters:

| Parameter | Values | Default (REST) |
| --- | --- | --- |
| view | compact, full (snapshot compact only) | compact |
| format | json, md, txt, tsv | json |
| delivery | inline, reference | inline |

```sh
curl -fsS -H "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  "$GATEWAY_URL/api/v1/issues?format=tsv&fields=identifier,title,status"
ref=$(curl -fsS -H "Authorization: Bearer $MCP_ACCESS_TOKEN" \
  "$GATEWAY_URL/api/v1/issues?view=full&format=md&delivery=reference" | jq -er '.resource.url')
curl -fsS -H "Authorization: Bearer $MCP_ACCESS_TOKEN" "$GATEWAY_URL$ref"
```

Reference issuance validates the query but does not contact Multica. The JSON manifest has a query summary (NOT_FETCHED, not a status snapshot) and a relative signed resource URL, ending in the requested extension. Redemption requires the same bearer token, verifies the 15-minute signature and current configuration, and reruns the original allowlisted query with scope checks. The URL is a signed readable query descriptor, not an opaque file identifier or a public presigned URL. It contains query metadata, not credentials or response bodies. The content is **fresh at redemption**, may differ between reads, and is never stored. Credential or scope changes invalidate existing references. There is no R2, KV, D1, Durable Object, background job or new secret.

For quick status use compact inline data; defer long reports using full Markdown references. Full JSON remains the machine-readable source when exact types, nesting or missing values matter. Text formats preserve observation metadata and page boundaries; compact Markdown is tabular, full Markdown uses record sections with fenced multiline text, TXT uses labeled records, TSV uses escaped scalar cells and comment metadata lines. Text cells use backslash escapes, missing and null markers; TSV adds a leading apostrophe to potentially formula-like strings. They are display formats, not a lossless interchange contract. All REST results are capped at 512 KiB after serialization; narrow queries if necessary. Do not assume generic URL fetchers attach bearer headers. Use authenticated REST or the MCP fetch_resource tool. Fetching an entire deferred document still consumes its content tokens.

## Connect an MCP client (optional)

Set the Worker variable `ENABLE_MCP=false` to disable the MCP endpoint without affecting REST. MCP retains its full redacted JSON default for compatibility, and now accepts optional view, format, fields and delivery parameters. Use fetch_resource to redeem relative references. No OAuth-only clients are supported yet.

Use the **Streamable HTTP** transport and your actual endpoint. Clients must support sending an Authorization header:

```json
{
  "mcpServers": {
    "multica": {
      "url": "https://your-worker.your-subdomain.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_MCP_ACCESS_TOKEN"
      }
    }
  }
}
```

This is an illustrative configuration; client-specific syntax varies. Use a client secret store or environment variable expansion where supported, never commit this configuration with real credentials. Do not use the Multica PAT in the client.

| Client | Compatibility |
| --- | --- |
| Header-capable Streamable HTTP clients | Intended target; live testing required |
| Claude Code / Cursor / Codex / other CLI clients | Use their remote MCP/header configuration; not certified yet |
| MCP Inspector | Use the local proxy with the bearer header; direct browser Origin requests are blocked |
| ChatGPT web and other OAuth-only clients | Not supported by this bearer-only version; OAuth and account eligibility are separate requirements |

### Configuration diagnostics

If the gateway returns `503 service_not_configured`, query:

```sh
curl -sS -H "Authorization: Bearer $MCP_ACCESS_TOKEN" "$GATEWAY_URL/api/v1/diagnostics"
```

By default the response reports the version, `configured` and per-variable `MISSING`, `INVALID_FORMAT` or `VALID_FORMAT` status only. It never returns credential values and does not call Multica. `VALID_FORMAT` does not establish that a PAT works or that workspace/project access is granted. To additionally test upstream account authentication and the configured project list, append `?probe=upstream` to the diagnostics URL. This performs at most two fixed GET requests and reports only classified outcomes and upstream HTTP status codes, never upstream response bodies or exception messages. A project not in the returned list may be absent due to pagination, visibility or configuration. Normal REST errors also distinguish upstream HTTP, transport, timeout, body-read and JSON errors. If the client bearer secret itself is missing, malformed or reused as the PAT, diagnostics also returns a generic 503; check that secret privately and generate a separate 64-character hex value. Wrong client credentials return 401 if the configured client secret is valid. Workspace slugs are sent as `X-Workspace-Slug`; UUIDs as `X-Workspace-ID`. Project remains UUID-pinned.

For an existing one-click deployment, update the repository actually connected to Workers Builds, then verify the production deployment has the new version. Do not recreate the Worker or overwrite existing secrets unnecessarily.

### Verify access

An unauthenticated request to a configured REST or MCP endpoint should return HTTP 401. A deployment without valid configuration returns 503 after successful client authentication (or if the client credential itself is invalid); requests carrying a browser Origin header return 403. Use the MCP Inspector or a compatible client to initialize, discover tools, and call `list_projects`. Test a known issue in the configured project, compare its comments/runs/usage with the source system, and verify a foreign project issue is refused. Do not publish raw response logs.

## Tools

| Tool | Inputs | Description |
| --- | --- | --- |
| `list_projects` | none | Return the configured project |
| `list_issues` | optional limit (1–50), offset | List issues in the configured project |
| `get_issue` | issue_id (UUID) | Issue detail |
| `get_issue_comments` | issue_id (UUID) | Comments returned by upstream |
| `get_issue_runs` | issue_id (UUID) | Run history |
| `get_issue_usage` | issue_id (UUID) | Usage telemetry |
| `get_active_task` | issue_id (UUID) | Active task snapshot |

Results include an observation timestamp. Data is an upstream snapshot, not a live subscription. Pagination, full comment threads and upstream payload schemas are not yet certified. Unpriced usage counters do not demonstrate zero cost. Unsupported shapes fail closed rather than silently inventing results.

## Local development and CLI deployment

Requires Node.js 22+ and npm.

```sh
git clone https://github.com/Skyline-Gazer/Multica-MCP.git
cd Multica-MCP
npm install
npm test
npm run build
npm run test:runtime
umask 077
cp .dev.vars.example .dev.vars
# Edit .dev.vars privately, replacing all placeholders.
npm run dev
```

Connect to `http://localhost:8787/mcp` using a trusted header-capable client. Before production, review and commit a generated lockfile, verify the dry-run build, and run end-to-end tests with your dedicated account.

For manual deployment, authenticate Wrangler (`npx wrangler login`), configure the four secrets using `npx wrangler secret put NAME` (or the dashboard), and run `npm run deploy`. If Wrangler offers to create the Worker first, it must remain inaccessible until valid secrets are configured. Keep secrets out of command arguments, shell history and logs.

## Security model

- GET-only operation allowlist, fixed HTTPS upstream origin and manual redirect rejection (compatible with Workers runtime).
- Dedicated client bearer secret, no anonymous fallback, no browser-origin access; missing or invalid configuration fails closed.
- Single configured workspace and project; issue-specific operations verify membership before and after reading subresources.
- Upstream requests have a 12-second timeout and 512 KiB response cap per request. Known credential fields and configured secret strings are filtered; arbitrary sensitive content cannot be reliably sanitized.
- No application-level request/body logging or caching of tool results.

**Important limitations:** Multica PATs may have account-wide authority. Adapter membership checks are not atomic upstream authorization (a concurrent project move can create a race). Use an isolated, least-privilege account/workspace where possible. Do not share the bearer credential with untrusted clients or expose this as a multi-tenant service. Comments and task results may contain private data or prompt injection; treat them as data, not instructions. Rotate both credentials independently and revoke the PAT when retiring a deployment.

See [SECURITY.md](SECURITY.md) for reporting and deployment boundaries.

## Development status

- [x] Read-only REST routes, OpenAPI schema, compact views and page snapshots
- [x] Optional MCP compatibility using the same core
- [x] Cloudflare deploy template and secret discovery metadata
- [x] Mock-based tests for authorization, scope and bounded responses
- [x] Native Workers runtime regression test (mocked upstream HTTP; no live credentials)
- [x] Format negotiation and stateless authenticated reference delivery
- [ ] Live client interoperability for v0.3.0
- [ ] Committed dependency lockfile and reproducible install
- [ ] Live API, pagination and thread validation
- [ ] End-to-end deployed Worker / client interoperability tests
- [ ] Standard MCP OAuth authorization and revocation
- [ ] Independent security review before production

Write operations, agent dispatch, cancellation and automation are intentionally out of scope for the first release. Contributions that improve compatibility tests, documentation and security are welcome. Include sanitized reproducible fixtures rather than real credentials or workspace data.

## References

- [Multica authentication](https://multica.ai/docs/auth-tokens)
- [Multica API routes](https://github.com/multica-ai/multica/blob/main/server/cmd/server/router.go)
- [Cloudflare deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)
- [Cloudflare MCP handler](https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/)
- [MCP specification](https://modelcontextprotocol.io/)

## License

See [LICENSE](LICENSE).
