# OIDC relying-party layer: writing a purpose handler

For authors of Epic #1588 (single sign-in through an organization's identity provider) and of the federation chunks D and E. The layer is `App\Services\Oidc` in `packages/api`. It runs the OIDC protocol and gives your code verified claims. It does not decide what the claims mean.

## What the layer does, and does not do

Does: discovery with issuer pinning, key set cache, authorization request (state, nonce, PKCE S256, fixed redirect URI), a database flow row bound to the browser by an HttpOnly cookie, one generic callback, token exchange (`none`, `client_secret_basic`, `client_secret_post`), id-token validation (RS256 and ES256, issuer, audience, nonce, times, `max_age`).

Does not: map a claim to an account, create a user, issue a session or token, show a screen, or store a client secret. That is all yours.

## The interface

`App\Services\Oidc\OidcPurposeHandler`:

| Method | When | You return |
|--------|------|------------|
| `purpose(): string` | at registration | A stable name of at most 32 characters (`federation`, `sso`). It is stored in each flow. |
| `clientSecret(OidcFlowContext): ?string` | when the code is redeemed, only for a confidential client | The secret, or null for a public client. The layer never stores it. |
| `complete(OidcVerifiedSignIn, Request): Response` | every check passed | The browser response, usually a redirect after you issued your own session. |
| `fail(string $reason, ?OidcFlowContext, Request): Response` | any failure | A response that looks the same for every reason. `$flow` is null when no flow was found. |

`OidcVerifiedSignIn` carries `claims` (verified id-token claims; `exp`, `iat`, `nbf`, `auth_time` are Unix timestamps), `subject()`, `refreshToken` (the provider's refresh token when it sent one; yours to keep, encrypted, or to drop) and the `OidcFlowContext` (`purpose`, `issuer`, `clientId`, `clientAuth`, and `data`: the context array you passed to `begin()`).

Register once in a service provider's `boot()`:

```php
app(OidcPurposeRegistry::class)->register(new MyHandler());
```

The registry is a singleton. Registering twice under one purpose replaces the first.

## Starting a flow

```php
$start = app(OidcRelyingParty::class)->begin(
    purpose: 'sso',
    issuer: $approvedIssuer,                       // exactly what an admin approved
    client: new OidcClient($clientId, OidcClient::AUTH_BASIC),
    scopes: ['offline_access'],                    // `openid` is always sent
    context: ['invitation' => 42],                 // encrypted with the flow, handed back to you
    maxAge: null,                                  // seconds; also sends prompt=login
);

return redirect($start->url)->withCookie($start->cookie);   // the cookie must go with this response
```

`begin()` throws `OidcException` (with a `reason`) when the issuer is invalid, discovery fails, the provider does not support S256 or the chosen client authentication. It never takes a redirect URI: the one redirect URI of the workspace is `OidcRelyingParty::redirectUri()` (`/api/v1/oidc/callback` on the public origin). Register that URI at the provider.

## Rules a handler must keep

- **The issuer is approved by a person first.** Pass `begin()` only an issuer that an admin approved. Never an address typed by a visitor: the layer fetches it. Look the typed value up in your own approved table and refuse before calling.
- **Identity is the pair (issuer, `sub`).** Never match by email or username across providers. `sub` is an opaque, case-sensitive string of at most 255 bytes.
- **Answer every failure alike.** `fail()` receives a `reason` for logs and tests (see the constants in `OidcException`); it must not reach the page. A different message per reason tells an attacker which check failed.
- **Do not trust claims you did not check.** `name`, `preferred_username` and `amr` are text from another system: cap their length and escape on output.
- **`complete()` runs once per flow.** A second callback with the same cookie never reaches you.
- **A secret is read at redemption.** Keep client secrets encrypted at rest in your own table.

## Limits and refusals the layer enforces

Discovery, key set and token endpoint are fetched only through `OidcFetcher`: `https` on the origin of the approved issuer (or loopback `http` when `APP_ENV` is `local` or `testing`), every resolved address public, the connection pinned to the checked address, no redirects, 5 seconds, body caps (64 KiB discovery and token, 256 KiB key set). A discovery document must name the approved issuer byte for byte and keep every endpoint on the issuer's origin. An unknown `kid` causes at most one key refetch per 5 minutes per issuer, counted in the database. The callback allows 30 requests per minute per client address.

Tests that pin this behaviour: `tests/Unit/Oidc`, `tests/Feature/Oidc`, and for the shared fetcher `tests/Feature/Mcp/CimdResolverTest.php`. Reusable test helpers: `Tests\Support\FakesOidcProvider` (keys, signed tokens, scripted provider) and `Tests\Support\RecordingOidcHandler`.
