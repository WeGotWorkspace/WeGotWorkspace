<?php

declare(strict_types=1);

namespace App\Services\Principal;

use App\Events\ProjectCollaboratorRemoved;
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
 * HTTP signaling for the principal presence mesh (`p_` rooms).
 *
 * Peer identity: the authenticated Sabre username is the owner (stored as
 * `owner_user = u:{username}` and exposed as `user` in the roster — the
 * authoritative identity for clients). The peer id itself is
 * `{sanitized-username}-{6 random hex}`: the prefix is diagnostic, the random
 * suffix keeps multiple tabs of the same user apart.
 */
final class PrincipalSignalingService
{
    private const MAX_PEERS_PER_ROOM = 32;

    private readonly HttpSignalingStore $store;

    public function __construct(
        private PrincipalActorResolver $actors,
        private PrincipalRoomAuthorizer $rooms,
        private RtcSettingsService $rtcSettingsService,
        private RtcRelayService $relays,
    ) {
        $this->store = new HttpSignalingStore(RtcSignalingPolicy::principal());
    }

    /**
     * ICE settings for a room the caller may join. The room in the URL counts:
     * a group room answers only to its current members.
     *
     * @param  array<string, mixed>  $body
     * @return array{stunUrls: string, turnAvailable: bool, forceRelay: bool, debug: bool}
     */
    public function rtcSettings(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $username = $this->actors->requireUsername($request);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $this->rooms->assertMayJoin($room, $username);

            return $this->rtcSettingsService->publicSettings();
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{turn: array{urls: list<string>, username: string, credential: string, ttl: int}}
     */
    public function relay(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $username = $this->actors->requireUsername($request);
            $ownerMarker = $this->actors->ownerMarker($username);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $this->assertStillMayJoin($room, $username, $ownerMarker);

            return $this->relays->issue($this->store, 'principal', $room, $ownerMarker, $body);
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{peerId: string, peers: list<array{id: string, name: string, user?: string}>}
     */
    public function join(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            $username = $this->actors->requireUsername($request);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $this->rooms->assertMayJoin($room, $username);

            $name = mb_substr(trim((string) ($body['name'] ?? '')), 0, 64);
            if ($name === '') {
                $name = $username;
            }

            $peerId = $this->makePeerId($username);
            $ownerMarker = $this->actors->ownerMarker($username);
            $browserId = RtcBrowserId::read($body);
            $this->store->deleteOwnedPeersExcept($room, $ownerMarker);
            $this->store->upsertPeer($room, $peerId, $name, $ownerMarker, time(), $browserId, [
                'caps' => RtcPeerCaps::encode($body['caps'] ?? null),
                'net' => RtcNetClass::normalize($body['net'] ?? null),
                'fp' => RtcCertFingerprint::normalize($body['fp'] ?? null),
            ]);
            if ($browserId !== null) {
                $this->store->deletePeersForBrowser($room, $browserId, $peerId);
            }

            if ($this->store->countPeers($room) > self::MAX_PEERS_PER_ROOM) {
                $this->store->deletePeer($room, $peerId);
                $this->fail('room_full', 409);
            }

            return [
                'peerId' => $peerId,
                'peers' => $this->store->peerList($room, $peerId),
            ];
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{peers: list<array{id: string, name: string, user?: string}>, messages: list<array<string, mixed>>, rosterSig: string}|array{unchanged: true, rosterSig: string}
     */
    public function poll(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            $username = $this->actors->requireUsername($request);
            $ownerMarker = $this->actors->ownerMarker($username);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $peerId = $this->store->cleanPeer($body['peerId'] ?? null);
            $this->assertStillMayJoin($room, $username, $ownerMarker);
            $this->store->assertPeerOwnedByActor($room, $peerId, $ownerMarker);

            $sig = $body['sig'] ?? null;

            return $this->store->poll(
                $room,
                $peerId,
                max(0, (int) ($body['since'] ?? 0)),
                is_string($sig) && $sig !== '' ? $sig : null,
            );
        });
    }

    /**
     * @param  array<string, mixed>  $body
     * @return array{ok: true, peers: list<array<string, mixed>>, messages: list<array<string, mixed>>, rosterSig: string}
     */
    public function send(Request $request, array $body): array
    {
        return $this->run(function () use ($request, $body): array {
            $this->store->pruneOldRowsSampled();

            $username = $this->actors->requireUsername($request);
            $ownerMarker = $this->actors->ownerMarker($username);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $from = $this->store->readSendFrom($body);
            $to = $this->store->cleanPeer($body['to'] ?? null);
            $this->assertStillMayJoin($room, $username, $ownerMarker);
            $this->store->assertPeerOwnedByActor($room, $from, $ownerMarker);

            $type = (string) ($body['type'] ?? '');
            $this->store->send($room, $from, $to, $type, $body['payload'] ?? null);

            return ['ok' => true] + $this->store->pendingMailbox($room, $from);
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

            $username = $this->actors->requireUsername($request);
            $ownerMarker = $this->actors->ownerMarker($username);
            $room = $this->rooms->cleanRoom($body['room'] ?? null);
            $peerId = $this->store->cleanPeer($body['peerId'] ?? null);
            try {
                $this->rooms->assertMayJoin($room, $username);
            } catch (RealtimeApiException $denied) {
                // Leaving without access only ends the caller's own presence.
                $this->store->leaveOwnPeerOr($room, $peerId, $ownerMarker, $denied);

                return ['ok' => true];
            }
            // A tab closing twice or after the peer timed out: nothing is left to leave, so
            // answer ok instead of a 404 that WAFs read as probing (the peer id carries the user name).
            if ($this->store->peerIsGone($room, $peerId)) {
                return ['ok' => true];
            }
            $this->store->assertPeerOwnedByActor($room, $peerId, $ownerMarker);
            $this->store->leave($room, $peerId);

            return ['ok' => true];
        });
    }

    /**
     * The push read's access check (#2287), like a poll's: a member removed
     * from the group leaves the room (its `RtcRoom` state changes, so the tab
     * polls and gets the 403) instead of being kept alive by the push read.
     * Runs at most every {@see RtcPushHeartbeat::RECHECK_SECONDS} per peer.
     *
     * @return bool whether the caller's peers in the room may be kept alive
     */
    public function recheckForPushHeartbeat(string $username, string $room): bool
    {
        try {
            $this->assertStillMayJoin($room, $username, $this->actors->ownerMarker($username));
        } catch (RealtimeApiException) {
            return false;
        }

        return true;
    }

    /**
     * A collaborator lost their grant on a Project (#2841): their peers leave the
     * Project room at once, so the others stop seeing them before their next poll
     * (which would also refuse them).
     */
    public function dropFromProjectRoom(ProjectCollaboratorRemoved $removed): void
    {
        $this->store->leaveOwnedPeers(
            PrincipalRoomAuthorizer::PROJECT_ROOM_PREFIX.$removed->projectId,
            $this->actors->ownerMarker($removed->username),
        );
    }

    /**
     * Room access is checked on every request, not only on join, so a member
     * removed from a group is out of its room on their next poll. The check
     * runs before the peer lookup: without access to the room, every peer id
     * gets the same answer. On refusal the caller's own peers in the room are
     * removed, so the others stop seeing them in the roster.
     */
    private function assertStillMayJoin(string $room, string $username, string $ownerMarker): void
    {
        try {
            $this->rooms->assertMayJoin($room, $username);
        } catch (RealtimeApiException $denied) {
            $this->store->leaveOwnedPeers($room, $ownerMarker);
            throw $denied;
        }
    }

    /**
     * Peer id: sanitized username prefix (readability/diagnostics) + random suffix
     * (multi-tab). Characters outside the participantId route charset map to `-`.
     */
    private function makePeerId(string $username): string
    {
        $safe = preg_replace('/[^A-Za-z0-9_-]/', '-', $username) ?? '';
        $safe = substr($safe, 0, 64);
        if ($safe === '') {
            $safe = 'user';
        }

        return $safe.'-'.bin2hex(random_bytes(3));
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
