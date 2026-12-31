# Native clients

How an app outside the browser (WeGotDrive for macOS, repository `files-client`) finds a workspace, signs in and stays in step with the server. What it does with files is in [JMAP blob assembly](../../packages/api/docs/files/jmap-blob-assembly.md) and [JMAP FileNode](../../packages/api/docs/files/jmap-filenode-design.md); how often it may ask is in [Native clients](../realtime-capacity.md#native-clients) of the capacity doc.

## Discovery and the contract

`GET /api/v1/native/discovery` is public. It gives the workspace name, the contract version, the oldest contract the server still answers, the oldest app version and the sign-in endpoints, so a wrong address or an old server fails before anyone types a password. The JMAP Session carries the same versions under `https://wegotworkspace.org/jmap/native-client`.

Installed apps update later than servers. `NativeContractTest` lists every call the client makes. When a change breaks one, raise `NativeContract::VERSION` and keep the old call for one version.

## Sign-in

Authorization code with PKCE (RFC 7636, RFC 8252), in the system browser, on the existing login page. Two-factor works because it is the same page.

1. The app opens `/oauth/native/authorize` with `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state` and `device_label`.
2. A sign-in older than 10 minutes, or from before a sign-out everywhere, is asked for again.
3. The person sees the device name, the workspace and their account, and chooses Authorize or Deny. There is no remembered yes.
4. The browser goes to the app's own address with `code`, `state` and `iss`, or with `error=access_denied`. The app must compare `state` with its own and `iss` with `signIn.issuer` (RFC 9207), so one workspace cannot use the code of another.
5. `POST /api/v1/native/tokens` trades the code and the PKCE verifier for an access token and a refresh token, both in the body.

Why not Passport: it is the server for AI assistants, with its own scopes and tokens that REST and JMAP refuse. A device uses the same tokens as the web apps, so every access rule applies to it unchanged.

## Two kinds of refresh token

|                                | Browser                             | Native device                   |
| ------------------------------ | ----------------------------------- | ------------------------------- |
| Travels in                     | `wgw_refresh` HttpOnly cookie       | request and response body       |
| Refreshed at                   | `POST /auth/refresh`                | `POST /native/tokens`           |
| Row in `native_devices`        | no                                  | yes, its id is the token family |
| Admin role in the access token | if the person is an admin           | never                           |
| Signed out from another place  | access token works until it expires | access token stops at once      |

Neither is accepted where the other belongs. A script that gets hold of a browser's token cannot trade it for one it can read, and the cookie flow never puts a token in a body.

Both rotate in the same way: the old token gives the same answer for 60 seconds, so a lost answer costs nothing, and after that its use signs the device out.

## Signing out

- The person: the JMAP type `Device` (`urn:wgw:jmap:account-security`, #3229): `Device/query` and `Device/get` list them, `Device/set` with `destroy` signs one out at once. Someone else's device is `notFound`.
- The app: `POST /api/v1/native/tokens/revocations` with its refresh token.
- Sign-out everywhere, a password change or a disabled account end all devices, and a code that was on its way.

## Not built

- The Settings screen for devices; the JMAP type is there.
- Limits on what a device may do. Its token reaches everything the person reaches except admin, not only files.
- Waking a device over push ([capacity doc](../realtime-capacity.md#native-clients)).
