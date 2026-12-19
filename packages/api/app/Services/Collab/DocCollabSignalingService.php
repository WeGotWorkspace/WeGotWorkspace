<?php

declare(strict_types=1);

namespace App\Services\Collab;

use App\Exceptions\RealtimeApiException;
use App\Services\Rtc\RtcRelayService;
use App\Services\Rtc\RtcSettingsService;
use App\Services\Rtc\Signaling\HttpSignalingStore;
use App\Services\Rtc\Signaling\RtcBrowserId;
use App\Services\Rtc\Signaling\RtcCertFingerprint;
use App\Services\Rtc\Signaling\RtcNetClass;
use App\Services\Rtc\Signaling\RtcPeerCaps;
use App\Services\Rtc\Signaling\RtcPushHeartbeat;
use App\Services\Rtc\Signaling\RtcSignalingException;
use App\Services\Rtc\Signaling\RtcSignalingPolicy;
use Illuminate\Http\Request;

/**
 * HTTP signaling for docs WebRTC mesh.
 *
 * Contract C5: authorization runs on the canonical room (drive path or note UID),
 * while the signaling tables are keyed by `CollabRoomPolicy::roomKey()` so any
 * path length or character set fits `collab_peers.room` / `collab_messages.room`.
 */
final class DocCollabSignalingService
{
    private const MAX_PEERS_PER_ROOM = 20;

    private readonly HttpSignalingStore $store;

    public function __construct(
        private CollabActorResolver $actors,
        private CollabRoomPolicy $rooms,
        private CollabJoinAuthorizer $joinAuthorizer,
        private RtcSettingsService $rtcSettingsService,
        private RtcRelayService $relays,
        private CollabTicketIssuer $tickets,
    ) {
        $this->store = new HttpSignalingStore(RtcSignalingPolicy::collab());
    }

    /**
     * @return array{stunUrls: string, turnAvailable: bool, forceRelay: bool, debug: bool}
     */
    public function rtcSettings(Request $request): array
    {
        return $this->run(function () use ($request): array {
            $this->actors->requireUsername($request);

            return $this->rtcSettingsService->publicSettings();
        });
    }

    /**
     * Everything a client needs before it dials: the ICE configuration and the
     * public half of the ticket key, as a JWK with its `kid` so the client can
     * cache it per key id. The payload is only served to an actor that may read
     * the document — the room id alone is not a capability.
     *
     * @param  array<string, mixed>  $body
     * @return array{rtc: array{stunUrls: string, turnAvailable: bool, forceRelay: bool, debug: bool}, collabTicket: array{kid: string, jwk: array<string, string>}}
     */
    public function configuration(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $principal = $this->actors->requirePrincipal($request);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $this->joinAuthorizer->assertMayJoin($room, $principal);
            $jwk = $this->tickets->publicJwk();

            return [
                'rtc' => $this->rtcSettingsService->publicSettings(),
                'collabTicket' => ['kid' => $jwk['kid'], 'jwk' => $jwk],
            ];
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{turn: array{urls: list<string>, username: string, credential: string, ttl: int}}
     */
    public function relay(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            [$principal, $ownerMarker, $room, $roomKey] = $this->peerRequest($request, $body);
            $this->assertStillMayJoin($room, $roomKey, $principal, $ownerMarker);

            return $this->relays->issue($this->store, 'collab', $roomKey, $ownerMarker, $body);
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{peerId: string, peers: list<array{id: string, name: string}>, ticket: string}
     */
    public function join(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            [$principal, $ownerMarker, $room, $roomKey] = $this->peerRequest($request, $body);
            $access = $this->joinAuthorizer->authorize($room, $principal);
            $name = mb_substr(trim((string) ($body['name'] ?? '')), 0, 64);
            if ($name === '') {
                $this->fail('name_required');
            }

            $peerId = bin2hex(random_bytes(8));
            $now = time();
            $browserId = RtcBrowserId::read($body);
            // The access right is computed here and nowhere else: the column
            // defaults to read, so a row that never saw this write cannot edit.
            // It is resolved from the canonical path, while the peer row lives
            // under the hashed room key.
            $this->store->upsertPeer($roomKey, $peerId, $name, $ownerMarker, $now, $browserId, [
                'caps' => RtcPeerCaps::encode($body['caps'] ?? null),
                'net' => RtcNetClass::normalize($body['net'] ?? null),
                'fp' => RtcCertFingerprint::normalize($body['fp'] ?? null),
                'access' => $access,
                'room_path' => $room,
            ]);
            // Evict this browser's leftover peer (reload), not the owner's other
            // device. A laptop and a tablet keep distinct browser ids.
            if ($browserId !== null) {
                $this->store->deletePeersForBrowser($roomKey, $browserId, $peerId);
            }

            if ($this->store->countPeers($roomKey) > self::MAX_PEERS_PER_ROOM) {
                $this->store->deletePeer($roomKey, $peerId);
                $this->fail('room_full', 409);
            }

            return [
                'peerId' => $peerId,
                'peers' => $this->store->peerList($roomKey, $peerId),
                'ticket' => $this->tickets->issue($roomKey, $principal['username'], $peerId, $access, $now),
            ];
        });
    }

    /**
     * Contract C2 refresh and revocation. The share grant is re-read on every
     * poll, so losing access ends the live session instead of waiting out the
     * peer timeout, and a downgrade reaches both the peer row and the ticket.
     *
     * @param  array<string, mixed>  $body
     * @return array{peers: list<array{id: string, name: string}>, messages: list<array<string, mixed>>, rosterSig: string, ticket: string}|array{unchanged: true, rosterSig: string}
     */
    public function poll(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            [$principal, $ownerMarker, $room, $roomKey] = $this->peerRequest($request, $body);
            $peerId = $this->store->cleanPeer($body['peerId'] ?? null);
            $access = $this->assertStillMayJoin($room, $roomKey, $principal, $ownerMarker);
            $this->store->assertPeerOwnedByActor($roomKey, $peerId, $ownerMarker);

            $this->store->rewriteAccess($roomKey, $peerId, $access);
            $knownRosterSig = is_string($body['sig'] ?? null) ? (string) $body['sig'] : null;
            // A 204 carries no ticket, so the handover window at the start of
            // every grid step answers in full instead.
            if ($this->tickets->inHandoverWindow()) {
                $knownRosterSig = null;
            }

            $result = $this->store->poll($roomKey, $peerId, max(0, (int) ($body['since'] ?? 0)), $knownRosterSig);
            if (($result['unchanged'] ?? false) === true) {
                return $result;
            }
            $result['ticket'] = $this->tickets->issue($roomKey, $principal['username'], $peerId, $access);

            return $result;
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{ok: true, peers: list<array<string, mixed>>, messages: list<array<string, mixed>>, rosterSig: string, ticket: string}
     */
    public function send(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            [$principal, $ownerMarker, $room, $roomKey] = $this->peerRequest($request, $body);
            $from = $this->store->readSendFrom($body);
            $access = $this->assertStillMayJoin($room, $roomKey, $principal, $ownerMarker);
            $this->store->assertPeerOwnedByActor($roomKey, $from, $ownerMarker);
            $this->store->rewriteAccess($roomKey, $from, $access);

            $type = (string) ($body['type'] ?? '');
            if ($type === 'yjs' || $type === 'yjs-sv') {
                (new CollabYjsMailbox)->deliver(
                    $this->store,
                    $roomKey,
                    $from,
                    $body['to'] ?? null,
                    $type,
                    $body['payload'] ?? null,
                    $access,
                );
            } else {
                $to = $this->store->cleanPeer($body['to'] ?? null);
                $this->store->send($roomKey, $from, $to, $type, $body['payload'] ?? null);
            }

            return ['ok' => true] + $this->store->pendingMailbox($roomKey, $from) + [
                'ticket' => $this->tickets->issue($roomKey, $principal['username'], $from, $access),
            ];
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{ok: true}
     */
    public function leave(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            [$principal, $ownerMarker, $room, $roomKey] = $this->peerRequest($request, $body);
            $peerId = $this->store->cleanPeer($body['peerId'] ?? null);
            try {
                $this->joinAuthorizer->assertMayJoin($room, $principal);
            } catch (RealtimeApiException $denied) {
                // Leaving without access only ends the caller's own presence.
                $this->store->leaveOwnPeerOr($roomKey, $peerId, $ownerMarker, $denied);

                return ['ok' => true];
            }
            // A tab closing twice or after the peer timed out: nothing is left to leave, so
            // answer ok instead of a 404 that WAFs read as probing (the peer id carries the user name).
            if ($this->store->peerIsGone($roomKey, $peerId)) {
                return ['ok' => true];
            }
            $this->store->assertPeerOwnedByActor($roomKey, $peerId, $ownerMarker);
            $this->store->leave($roomKey, $peerId);

            return ['ok' => true];
        });
    }

    /**
     * The caller and the room of a peer request. Sign-in is checked before the
     * room name, so an anonymous caller gets 401 whatever room it names.
     *
     * @param  array<string, mixed>  $body
     * @return array{0: array{username: string, role: string}, 1: string, 2: string, 3: string} principal, owner marker, canonical room, room key
     */
    private function peerRequest(Request $request, array $body): array
    {
        $principal = $this->actors->requirePrincipal($request);
        $room = $this->rooms->cleanRoom($body['room'] ?? null);

        return [$principal, $this->actors->ownerMarker($principal['username']), $room, $this->rooms->roomKey($room)];
    }

    /**
     * The push read's access check (#2287): behind the push doorbell a quiet
     * room does not poll, so the push heartbeat re-checks a peer here before it
     * keeps the peer alive, at most every {@see RtcPushHeartbeat::RECHECK_SECONDS}.
     * Same outcome as a poll: without read access the caller's peers leave the
     * room (its `RtcRoom` state changes, so the tab polls and gets the 403), and
     * a changed right is written back to the roster. `$roomPath` is the
     * canonical room stored at join; it must still hash to the peer's room.
     *
     * @param  array{username: string, role: string}  $principal
     * @return bool whether the peer may be kept alive
     */
    public function recheckForPushHeartbeat(array $principal, string $roomKey, string $roomPath, string $peerId): bool
    {
        if ($this->rooms->roomKey($roomPath) !== $roomKey) {
            return false;
        }
        try {
            $access = $this->assertStillMayJoin($roomPath, $roomKey, $principal, $this->actors->ownerMarker($principal['username']));
        } catch (RealtimeApiException) {
            return false;
        }
        $this->store->rewriteAccess($roomKey, $peerId, $access);

        return true;
    }

    /**
     * Re-read document access on every request of a peer that is already in
     * the room (poll, send, relay). Losing read access ends the session
     * with a 403 the client acts on, and the caller's peers leave the room.
     * The check runs before the peer lookup, so without access every peer id
     * gets the same answer. Returns the current right; the caller writes it
     * back to the peer row, so the roster other peers read and the ticket
     * they verify both follow the grant.
     *
     * @param  array{username: string, role: string}  $principal
     * @return 'read'|'comment'|'write'
     */
    private function assertStillMayJoin(string $room, string $roomKey, array $principal, string $ownerMarker): string
    {
        try {
            return $this->joinAuthorizer->authorize($room, $principal);
        } catch (RealtimeApiException $denied) {
            $this->store->leaveOwnedPeers($roomKey, $ownerMarker);
            throw $denied;
        }
    }

    /**
     * @template T
     *
     * @param  callable(): T  $action
     * @return T
     */
    private function run(callable $action)
    {
        try {
            return $action();
        } catch (RtcSignalingException $exception) {
            throw RealtimeApiException::fromSignaling($exception);
        }
    }

    private function fail(string $error, int $status = 400, ?string $message = null): never
    {
        throw new RealtimeApiException($status, $error, $message);
    }
}
