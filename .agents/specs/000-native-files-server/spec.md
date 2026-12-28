Source: ad-hoc

# Server support for the native client WeGotDrive

Six server changes WeGotDrive, the native Drive client (macOS first, iOS later), needs. The client and its full design live in the `files-client` repository, spec `000-native-files-client`; its chunk ids are reused here so both plans read the same. No GitHub issue exists yet.

## Goal

A File Provider client can sync the Drive through JMAP with correct file times, safe deletes, a change feed that arrives in pages, a polling budget that fits an office behind one address, and a sign-in of its own that the person can see and revoke per device. The web apps keep working exactly as before.

## Non-goals

- The client itself, and the push relay that would wake a phone (only the shape of that channel is written down).
- A Settings screen for signed-in devices: the API is here, the screen is separate UI work.
- WebDAV as a sync base, and any change to how the web apps talk to the server.
- A rate limiter that protects the host's firewall from all traffic on one address.

## Affected packages

- packages/api | docs

## Technical constraints

- Every extension of `FileNode/set` sits behind a capability in `using`. A client that does not name it gets the old behaviour, including the old refusals.
- `openapi/openapi.json` describes every new route and field; the generated types follow it.
- The refresh cookie stays the only refresh credential for browsers. A refresh token in a response body exists only for a native device, and one kind of token is never accepted where the other belongs.
- Sign-in paths follow the security skill: limits before work, limiter keys the caller cannot mint, tests that try the bypass.
- Shared hosting: no long-lived connections and no extra processes.

## Edge cases

- New bytes with the size and time of the version they replace: WebDAV ETags must still change.
- A file whose content hash is still pending has no reliable version, so a conditional delete of it is refused.
- One move or copy of a folder writes thousands of changes under one sequence number, more than a page holds.
- The set of Teams or shares changes between two pages of changes: the client resyncs, as today.
- A refresh answer is lost on the way: the same token works once more for a short time, as for browsers.
- A device is revoked while it holds a valid access token.
