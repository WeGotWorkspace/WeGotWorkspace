# API auth

## Wire contract (parity)

- RS256 bearer + refresh rotation; same JSON keys as OpenAPI `AuthTokenResponse`
- The refresh token is cookie-borne (`wgw_refresh`, HttpOnly, path `<webBase>/api/v1/auth`). It is not in the JSON body and is not accepted from the request body. The one exception is a native device (the Mac app): its refresh token is returned in the body of `native/tokens`, kept in the system Keychain, and revocable per device. The browser rules do not change.
- Endpoints: `auth/token`, `auth/session`, `auth/refresh`, `auth/revoke`, `me`, `/.well-known/jwks.json`

## Implementation (greenfield)

- Auth logic in injectable services + Eloquent/`users` + `principals` — not static `ApiAuth` + `\PDO`
- Rate-limit login in service layer
- Roles: `guest` | `user` | `admin`

## Do not

- Reintroduce `WgwRuntime` to populate `$_SERVER` for auth
- Copy `ApiAuth` / `ApiRevocationStore` verbatim without Laravel wiring
