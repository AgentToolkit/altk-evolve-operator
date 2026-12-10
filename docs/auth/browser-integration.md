# Browser authentication integration

Enterprise browser sign-in is not needed for the standalone local PoC. It is
needed when demonstrating browser access to an authenticated, multi-user Evolve
instance. It does not require Evolve to implement an identity provider or to adopt
one enterprise's login flow.

## Ownership

The public runtime validates API credentials and derives the subject, instance
boundary and permissions. The browser authentication layer owns sign-in, session
cookies, refresh, logout and upstream token exchange. That layer may be an
enterprise gateway or the existing customer agent's backend. The private hub owns
tenant provisioning and organization-specific identity policy; none of its code
or configuration belongs in the public operator repository.

Local mode remains explicit and single-owner. Authentication failure must never
select Local mode. The public operator's enterprise deployments continue to
require OIDC; a login proxy does not remove that requirement.

## Supported deployment patterns

| Pattern | Browser session owner | Evolve receives |
| --- | --- | --- |
| Local laptop | No login/session required | Explicit fixed local principal |
| Enterprise gateway | A deployment-managed OIDC/session gateway | A verifiable token scoped to the current user and Evolve instance |
| Existing agent UI/backend | The application's existing login and session layer | A forwarded or exchanged user-scoped Evolve token |
| MCP/REST client | The application or workload credential manager | Bearer token directly; no browser cookie requirement |

The gateway can federate an enterprise's SAML or other sign-in scheme into the
configured OIDC/token boundary. Evolve does not need to implement each upstream
protocol. Do not assume a provider's ordinary ID token or opaque access token is
already a valid Evolve credential.

## Current token contract

The runtime currently verifies RS256 JWTs from a configured HTTPS issuer and
its bounded JWKS discovery, configured audiences, expiry, a nonempty `sub`, an
`evolve_tenant` claim matching the instance, and Evolve permission scopes.
An enterprise token broker may need to produce this credential. Claims mapping
and exchanges are deployment policy, not browser input.

Keep the canonical subject consistent between the agent's memory calls and the
memory UI. Do not substitute an administrator or shared service account for the
user. Do not derive identity from email, conversation IDs, URL parameters, or
unverified `X-User`/`X-Tenant` headers. A conversation deep link selects content;
it grants no access.

## Same-origin browser contract

Serve `/ui/` and `/api/evolve/` through the same trusted HTTPS origin. The public
UI uses same-origin fetch credentials and sends `X-Evolve-UI: 1`. It does not
store gateway access/refresh tokens in JavaScript storage. The runtime itself
continues to ignore browser cookies; the gateway validates the session and
adds the appropriate Authorization header on the protected upstream hop.

For an expired or missing session, API requests must receive a JSON HTTP 401
response, not a redirect that returns an HTML login page to fetch. The gateway
may add:

```
X-Evolve-Login: /auth/login
```

The UI then displays **Sign in** instead of a bearer-token field. Only a simple
same-origin path is accepted; absolute URLs, protocol-relative URLs, query
strings and backslashes are rejected. The login endpoint may redirect to the
configured identity provider. Preserve the original UI deep link in authenticated
login state and validate return destinations at the gateway.

Without this header, a real 401 still exposes the developer bearer-token fallback.
A 403 is an authorization denial, not an automatic login loop. A 503 is a service
outage, not a reason to request credentials. Cookies are included only for the
same origin, never a URL supplied by an agent or user.

## Gateway obligations

- Use secure, HttpOnly session cookies. Prefer opaque sessions with credentials
  kept server-side. Choose SameSite behavior to match the actual login flow.
- Protect all state-changing requests against CSRF. Validate the configured public
  Origin and the UI request header (or a stronger session-bound CSRF mechanism).
  The header alone is not authentication. Do not allow credentialed cross-origin
  requests from arbitrary sites. Evolve actions use POST even for some reads;
  apply protection consistently.
- Strip caller-supplied identity/authorization headers before adding the session's
  upstream credential. Preserve the original user, tenant boundary and permissions.
- Keep session state and login state valid across gateway replicas; don't require
  callbacks to return to the pod that began login.
- Support expiry, refresh, logout and account switching. Evolve's **Disconnect**
  clears page state; it is not a promise to terminate the enterprise SSO session.
  Provide logout/account controls in the gateway or host application.
- Preserve verified TLS to Evolve, and restrict direct upstream network access.
  Evolve still validates the token even when the caller bypasses browser routing.
- Permit only the intended Evolve API routes as proxy destinations; do not create
  a general-purpose URL-forwarding endpoint.

## Comparison with CUGA

CUGA's `backend/server/auth/oidc_client.py` implements configurable OIDC discovery,
authorization code + PKCE, and an optional enterprise service-token exchange.
Its server exposes login/callback/logout and uses an HttpOnly cookie; API auth
accepts either a cookie or a bearer token. These are useful integration patterns,
not a requirement to embed CUGA in Evolve.

We do not copy its implementation wholesale. For example, its PKCE verifier map
is process-local and its cookie contains a token. A replicated enterprise gateway
must make explicit choices about shared login/session state, token storage and
rotation. Those concerns remain outside the memory engine.

## PoC acceptance and limits

Implemented and tested here: same-origin session transport; gateway sign-in
challenge handling; safe login path validation; Local behavior unchanged. A real
enterprise IdP/session gateway has not been deployed or qualified by these UI
tests. Before claiming enterprise browser sign-in acceptance, exercise login,
reload, deep links, expiry, refresh, logout, account switching, user isolation,
CSRF rejection, forged identity headers and gateway/runtime replica failover.

This separation follows the backend-for-frontend model described in
[RFC 10017](https://www.rfc-editor.org/rfc/rfc10017.html): the backend manages OAuth
credentials and the browser uses a cookie session.
