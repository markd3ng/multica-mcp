# Security policy

This experimental adapter is for trusted, single-user self-hosted deployments. It is not a multi-tenant authorization service. Do not use account-wide tokens to provide access to untrusted third parties. Use dedicated credentials with an expiration, limit workspace/project access upstream when possible, and rotate credentials after suspected exposure.

Report suspected vulnerabilities privately using GitHub's private vulnerability reporting if enabled, or request a private reporting channel from the maintainers without posting details publicly. Never include real secrets, private comments, or unredacted task transcripts in issues. Revoke exposed Multica PATs and rotate the downstream client token immediately.

Known gaps: live API contract qualification, atomic upstream scope enforcement, complete data minimization, standard OAuth, and independent security review. Mock tests alone are not a production security audit.

Both REST and MCP share the same bearer credential and upstream scope checks. Compact views minimize selected data; they are not a privacy boundary. Full responses remain explicitly available to the same trusted client. Do not expose this gateway to untrusted clients. Disable MCP with ENABLE_MCP=false if unused.

Reference URLs are HMAC-signed, expire after 15 minutes and require the same gateway bearer on redemption. They encode non-secret query metadata, not upstream responses; do not publish them. Signature scope includes current PAT, workspace, project and client secret. Redemption revalidates the original query and project membership. No storage or anonymous access. Text formatting does not establish trust in content or remove prompt-injection risk.

Optional /mcp/oauth is a separate read-only resource server. It requires an externally issued RS256 JWT, exact issuer, dedicated audience, pinned owner subject, expiration and multica:read scope. JWKS is operator-configured HTTPS on the issuer origin; no redirects. External authorization server owns login, client registration, PKCE, refresh and revocation. OAuth is off by default; rotating scope/owner configuration or disabling OAuth blocks access. Existing bearer interfaces remain available with their existing controls. Never configure a shared API audience or untrusted issuer. No write tools are exposed.
