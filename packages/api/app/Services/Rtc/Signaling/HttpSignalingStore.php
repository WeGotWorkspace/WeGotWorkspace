<?php

declare(strict_types=1);

namespace App\Services\Rtc\Signaling;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

final class HttpSignalingStore
{
    /** Same-owner rejoins within this window keep the previous peer pollable (simultaneous tab open). */
    private const JOIN_GRACE_SECONDS = 15;

    /** Fallback sampling rate for {@see pruneOldRowsSampled()}. */
    private const PRUNE_ONE_IN = 20;

    public function __construct(
        private readonly RtcSignalingPolicy $policy,
    ) {}

    private ?HttpSignalingMailbox $mailbox = null;

    private function mailbox(): HttpSignalingMailbox
    {
        return $this->mailbox ??= new HttpSignalingMailbox($this);
    }

    public function policy(): RtcSignalingPolicy
    {
        return $this->policy;
    }

    /**
     * Pruning is a room-wide sweep, so it does not belong on the hot poll path:
     * one request in twenty carries it, and the scheduler sweeps what the
     * sampling misses. Both legs ride the `seen_at` / `created_at` indexes.
     */
    public function pruneOldRowsSampled(?int $now = null): void
    {
        $oneIn = max(1, (int) config('wgw.rtc.prune_one_in', self::PRUNE_ONE_IN));
        if ($oneIn > 1 && random_int(1, $oneIn) !== 1) {
            return;
        }

        $this->pruneOldRows($now);
    }

    public function countStalePeers(?int $now = null): int
    {
        return $this->peerQuery()
            ->where('seen_at', '<', ($now ?? time()) - $this->policy->peerTimeoutSeconds)
            ->count();
    }

    public function pruneOldRows(?int $now = null): void
    {
        $now = $now ?? time();
        $cutoff = $now - $this->policy->peerTimeoutSeconds;
        // Peer ids are only unique inside a room. Delete the stale rows
        // themselves, then the mailbox for each (room, peer), never every
        // room that happens to reuse the id.
        $stalePeers = $this->peerQuery()
            ->where('seen_at', '<', $cutoff)
            ->get(['room', 'peer_id']);

        if ($stalePeers->isNotEmpty()) {
            // A poll between the snapshot and the delete refreshes `seen_at`.
            // Delete those exact pairs only while they are still stale, and
            // leave the mailbox (including `admit`) when the peer row survived.
            foreach ($stalePeers->chunk(50) as $chunk) {
                $this->peerQuery()
                    ->where('seen_at', '<', $cutoff)
                    ->where(function ($query) use ($chunk): void {
                        foreach ($chunk as $row) {
                            $room = (string) $row->getAttribute('room');
                            $peerId = (string) $row->getAttribute('peer_id');
                            $query->orWhere(function ($inner) use ($room, $peerId): void {
                                $inner->where('room', $room)->where('peer_id', $peerId);
                            });
                        }
                    })
                    ->delete();

                $this->messageQuery()
                    ->where(function ($query) use ($chunk, $cutoff): void {
                        foreach ($chunk as $row) {
                            $room = (string) $row->getAttribute('room');
                            $peerId = (string) $row->getAttribute('peer_id');
                            $query->orWhere(function ($inner) use ($room, $peerId, $cutoff): void {
                                $inner->where('room', $room)
                                    ->where(function ($peers) use ($peerId): void {
                                        $peers->where('from_peer', $peerId)->orWhere('to_peer', $peerId);
                                    })
                                    ->whereNotExists(function ($live) use ($room, $peerId, $cutoff): void {
                                        $live->selectRaw('1')
                                            ->from($this->policy->peersTable)
                                            ->where('room', $room)
                                            ->where('peer_id', $peerId)
                                            ->where('seen_at', '>=', $cutoff);
                                    });
                            });
                        }
                    })
                    ->delete();
            }
        }

        $this->messageQuery()
            ->where('created_at', '<', $now - $this->policy->messageRetentionSeconds)
            ->delete();
    }

    /**
     * @param  array{caps?: string, net?: string, access?: string, room_path?: string}  $facts
     *                                                                                          Join-time facts: advertised capabilities, measured network class, and
     *                                                                                          (collab only) the computed access right and the canonical room the
     *                                                                                          right was resolved from. The access column defaults to `read`, and
     *                                                                                          only this write can widen it. The push heartbeat (#2287) re-checks
     *                                                                                          the right on `room_path`, since `room` is only its hash.
     */
    public function upsertPeer(
        string $room,
        string $peerId,
        string $name,
        string $ownerMarker,
        int $now,
        ?string $browserId = null,
        array $facts = [],
    ): void {
        $row = [
            'room' => $room,
            'peer_id' => $peerId,
            'name' => $name,
            'owner_user' => $ownerMarker,
            'seen_at' => $now,
        ];
        $update = ['name', 'owner_user', 'seen_at'];
        if ($this->policy->persistBrowserId) {
            $row['browser_id'] = $browserId ?? '';
            $update[] = 'browser_id';
        }
        foreach (['caps', 'net'] as $column) {
            $row[$column] = $facts[$column] ?? '';
            $update[] = $column;
        }
        if ($this->policy->rosterIncludesAccess) {
            $row['access'] = $facts['access'] ?? RtcPeerAccess::READ;
            $update[] = 'access';
        }
        if (isset($facts['room_path'])) {
            $row['room_path'] = $facts['room_path'];
            $update[] = 'room_path';
        }

        $this->policy->peerModelClass::upsert([$row], ['room', 'peer_id'], $update);
    }

    /**
     * Re-resolved access right for a live peer (contract C2 refresh). The value
     * always comes from the share grant, so a downgrade reaches the roster the
     * other peers read without waiting for a rejoin.
     */
    public function rewriteAccess(string $room, string $peerId, string $access): void
    {
        if (! $this->policy->rosterIncludesAccess) {
            return;
        }

        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->update(['access' => RtcPeerAccess::normalize($access)]);
    }

    /** Measured network class, refreshed when a peer asks for a relay. */
    public function rememberNetClass(string $room, string $peerId, ?string $net): void
    {
        if ($net === null || $net === '') {
            return;
        }

        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->update(['net' => $net]);
    }

    public function countPeers(string $room): int
    {
        return $this->peerQuery()
            ->where('room', $room)
            ->count();
    }

    public function browserIdOfPeer(string $room, string $peerId): ?string
    {
        $browserId = $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->value('browser_id');

        return is_string($browserId) && $browserId !== '' ? $browserId : null;
    }

    public function deletePeer(string $room, string $peerId): void
    {
        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->delete();
    }

    /**
     * Drop leftover same-owner peers in this room (crashed/reloaded tabs).
     * Meet must not use this — a user can be in a call from two devices.
     *
     * @return list<string> deleted peer ids
     */
    public function deleteOwnedPeersExcept(string $room, string $ownerMarker, ?string $keepPeerId = null): array
    {
        if ($ownerMarker === '') {
            return [];
        }

        $graceCutoff = time() - self::JOIN_GRACE_SECONDS;
        $query = $this->peerQuery()
            ->where('room', $room)
            ->where('owner_user', $ownerMarker)
            ->where('seen_at', '<', $graceCutoff);
        if ($keepPeerId !== null && $keepPeerId !== '') {
            $query->where('peer_id', '!=', $keepPeerId);
        }

        $staleIds = $query->pluck('peer_id')->all();
        foreach ($staleIds as $id) {
            $this->leave($room, (string) $id);
        }

        return array_values(array_map(static fn ($id): string => (string) $id, $staleIds));
    }

    /**
     * Drop leftover peers from the same browser in this room (reload / second
     * tab). A second device has a different browser id and is left alone.
     *
     * @return list<string> deleted peer ids
     */
    public function deletePeersForBrowser(string $room, string $browserId, string $keepPeerId): array
    {
        if ($browserId === '' || ! $this->policy->persistBrowserId) {
            return [];
        }

        $staleIds = $this->peerQuery()
            ->where('room', $room)
            ->where('browser_id', $browserId)
            ->where('peer_id', '!=', $keepPeerId)
            ->pluck('peer_id')
            ->all();

        foreach ($staleIds as $id) {
            $this->leave($room, (string) $id);
        }

        return array_values(array_map(static fn ($id): string => (string) $id, $staleIds));
    }

    /**
     * Roster for one peer (contract C1). `user` is only ever an account name:
     * a guest owner marker is dropped, and meeting rosters ask for owners only
     * when the polling actor is authenticated, so guests never see member
     * usernames.
     *
     * @return list<array{id: string, name: string, user?: string, access?: string, caps?: list<string>, net?: string}>
     */
    public function peerList(string $room, string $selfId, ?bool $withOwner = null): array
    {
        $withOwner ??= $this->policy->rosterIncludesOwner;
        $columns = $this->rosterColumns();

        return array_values($this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', '!=', $selfId)
            // Same liveness test as the push roster, so the poll a ring triggers agrees with it.
            ->where('seen_at', '>=', time() - $this->policy->peerTimeoutSeconds)
            ->get($columns)
            ->map(fn (Model $row): array => $this->rosterEntry($row, $withOwner))
            ->all());
    }

    /**
     * One roster entry from a peer row selected with {@see rosterColumns()}.
     *
     * @return array{id: string, name: string, user?: string, access?: string, caps?: list<string>, net?: string}
     */
    public function rosterEntry(Model $row, bool $withOwner): array
    {
        $peer = [
            'id' => (string) $row->getAttribute('id'),
            'name' => (string) $row->getAttribute('name'),
        ];
        $owner = (string) ($row->getAttribute('owner_user') ?? '');
        if ($withOwner && str_starts_with($owner, 'u:')) {
            $peer['user'] = $this->ownerUsername($owner);
        }
        if ($this->policy->rosterIncludesAccess) {
            $peer['access'] = RtcPeerAccess::normalize($row->getAttribute('access'));
        }
        $caps = RtcPeerCaps::forRoster($row->getAttribute('caps'));
        if ($caps !== []) {
            $peer['caps'] = $caps;
        }
        $net = RtcNetClass::normalize(trim((string) ($row->getAttribute('net') ?? '')));
        if ($net !== '') {
            $peer['net'] = RtcSignalNames::wire($net);
        }

        return $peer;
    }

    /**
     * Columns {@see rosterEntry()} reads.
     *
     * @return list<string>
     */
    public function rosterColumns(): array
    {
        $columns = ['peer_id as id', 'name', 'caps', 'net', 'owner_user'];
        if ($this->policy->rosterIncludesAccess) {
            $columns[] = 'access';
        }

        return $columns;
    }

    /**
     * A peer id is a client-chosen handle, so joining one that another actor
     * already owns must not silently take it over: the mailbox and the slot in
     * the room belong to whoever claimed it first.
     */
    public function assertPeerIdFree(string $room, string $peerId, string $ownerMarker): void
    {
        $owner = $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->value('owner_user');

        if ($owner === null || (string) $owner === '') {
            return;
        }

        if (! hash_equals((string) $owner, $ownerMarker)) {
            throw new RtcSignalingException(409, [
                'error' => 'peer_id_taken',
                'code' => 'peer_id_taken',
                'message' => 'That peer id is in use — join again with a new one.',
            ]);
        }
    }

    /** Strip the `u:` owner marker so rosters carry the plain Sabre username. */
    private function ownerUsername(string $ownerMarker): string
    {
        return str_starts_with($ownerMarker, 'u:') ? substr($ownerMarker, 2) : $ownerMarker;
    }

    public function touchPeer(string $room, string $peerId, ?int $now = null): void
    {
        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->update(['seen_at' => $now ?? time()]);
    }

    public function assertPeerOwnedByActor(string $room, string $peerId, string $ownerMarker): void
    {
        $row = $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->first(['owner_user']);

        if ($row === null) {
            if ($this->policy->unknownPeerWhenMissing) {
                $this->fail('unknown_peer', 404, 'Unknown peer — refresh and join again');
            }
            $this->fail('forbidden', 403);
        }

        $owner = is_string($row->owner_user ?? null) ? $row->owner_user : '';
        if ($owner === '' || ! hash_equals($owner, $ownerMarker)) {
            $this->fail('forbidden', 403);
        }
    }

    /**
     * Marks a knocking peer as admitted (Meet channel-ACL join policy): set
     * when a channel member sends an admit control message; checked when the
     * peer re-joins without the knock name prefix. Lives on the peer row so
     * it dies with the peer (leave/timeout). Only the Meet policy's table
     * carries the column — collab/principal never call these.
     */
    public function markPeerAdmitted(string $room, string $peerId): void
    {
        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->update(['admitted' => true]);
    }

    /** A fresh knock always starts unadmitted, even on a reused peer id. */
    public function clearPeerAdmission(string $room, string $peerId): void
    {
        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->update(['admitted' => false]);
    }

    /**
     * Admission only counts for the actor that knocked: the owner marker must
     * match the peer row, so a stranger cannot ride an admitted peer id.
     */
    public function isPeerAdmitted(string $room, string $peerId, string $ownerMarker): bool
    {
        $row = $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->first(['owner_user', 'admitted']);
        if ($row === null || ! (bool) ($row->admitted ?? false)) {
            return false;
        }

        $owner = is_string($row->owner_user ?? null) ? $row->owner_user : '';

        return $owner !== '' && $ownerMarker !== '' && hash_equals($owner, $ownerMarker);
    }

    public function peerExists(string $room, string $peerId): bool
    {
        return $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->exists();
    }

    /**
     * Poll roster + pending messages. When the caller echoes the roster signature of a
     * previous poll (`$knownRosterSig`) and neither the roster nor the peer's mailbox
     * changed, a minimal `{unchanged: true}` marker is returned and payload building
     * (message fetch/delete, roster serialization) is skipped. The ack runs before that
     * fast path, so a 204 still shrinks the mailbox.
     *
     * @return array{peers: list<array{id: string, name: string, user?: string}>, messages: list<array<string, mixed>>, rosterSig: string, hasMoreChanges: bool}|array{unchanged: true, rosterSig: string}
     */
    /**
     * @return array{peers: list<array{id: string, name: string, user?: string}>, messages: list<array<string, mixed>>, rosterSig: string, hasMoreChanges: bool}|array{unchanged: true, rosterSig: string}
     */
    public function poll(
        string $room,
        string $peerId,
        int $since = 0,
        ?string $knownRosterSig = null,
        ?bool $withOwner = null,
    ): array {
        return $this->mailbox()->poll($room, $peerId, $since, $knownRosterSig, $withOwner);
    }

    /**
     * @return array{peers: list<array{id: string, name: string, user?: string, access?: string, caps?: list<string>, net?: string}>, messages: list<array{id: int, from: string, to: string, type: string, payload: mixed}>, rosterSig: string, hasMoreChanges: bool}
     */
    public function pendingMailbox(string $room, string $peerId, ?bool $withOwner = null): array
    {
        return $this->mailbox()->pendingMailbox($room, $peerId, $withOwner);
    }

    public function send(string $room, string $from, string $to, string $type, mixed $payload): void
    {
        $type = RtcSignalNames::canonical($type);
        if (! in_array($type, $this->policy->allowedSendTypes, true)) {
            $this->fail('bad_type');
        }

        if ($this->policy->requireLivePeersOnSend) {
            if (! $this->peerExists($room, $from) || ! $this->peerExists($room, $to)) {
                $this->fail('invalid_peer');
            }
        }

        $encoded = json_encode($payload);
        if ($encoded === false || strlen($encoded) > 200_000) {
            $this->fail('payload_too_large', 413);
        }

        $this->policy->messageModelClass::query()->create([
            'room' => $room,
            'from_peer' => $from,
            'to_peer' => $to,
            'type' => $type,
            'payload' => $encoded,
            'created_at' => time(),
        ]);

        if ($this->policy->trimMessagesOnSend) {
            $this->trimMessages($room);
        }

        $this->touchPeer($room, $from);
    }

    /**
     * Server-authored mailbox row. The allowed-type list guards client sends
     * only: `relay_hint` is a server decision, so a client that sends it is
     * answered with `bad_type`.
     *
     * @param  array<string, mixed>  $payload
     */
    public function insertServerMessage(string $room, string $from, string $to, string $type, array $payload): void
    {
        $this->policy->messageModelClass::query()->create([
            'room' => $room,
            'from_peer' => $from,
            'to_peer' => $to,
            'type' => RtcSignalNames::canonical($type),
            'payload' => json_encode($payload, JSON_THROW_ON_ERROR),
            'created_at' => time(),
        ]);
    }

    /**
     * True when this channel answers "unknown peer" for a missing peer and the peer is
     * no longer in the room. A leave for such a peer has nothing left to do.
     */
    public function peerIsGone(string $room, string $peerId): bool
    {
        return $this->policy->unknownPeerWhenMissing
            && ! $this->peerQuery()->where('room', $room)->where('peer_id', $peerId)->exists();
    }

    public function leave(string $room, string $peerId): void
    {
        $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->delete();

        if ($this->policy->leaveDeletesPeerMessages) {
            $this->messageQuery()
                ->where('room', $room)
                ->where(function ($query) use ($peerId): void {
                    $query->where('from_peer', $peerId)->orWhere('to_peer', $peerId);
                })
                ->delete();
        }
    }

    /**
     * Remove every peer this owner has in the room, with its mailbox. Used
     * when the owner no longer has access, so all of their tabs leave at once.
     */
    public function leaveOwnedPeers(string $room, string $ownerMarker): void
    {
        if ($ownerMarker === '') {
            return;
        }

        $peerIds = $this->peerQuery()
            ->where('room', $room)
            ->where('owner_user', $ownerMarker)
            ->pluck('peer_id')
            ->all();
        foreach ($peerIds as $peerId) {
            $this->leave($room, (string) $peerId);
        }
    }

    /**
     * Leave for a caller who no longer has access to the room. Only their own
     * peer counts; any other peer id, live or unknown, gets the room refusal.
     */
    public function leaveOwnPeerOr(string $room, string $peerId, string $ownerMarker, \Throwable $refusal): void
    {
        try {
            $this->assertPeerOwnedByActor($room, $peerId, $ownerMarker);
        } catch (RtcSignalingException) {
            throw $refusal;
        }
        $this->leaveOwnedPeers($room, $ownerMarker);
    }

    public function cleanPeer(mixed $peer): string
    {
        if (! is_string($peer) || preg_match($this->policy->peerIdPattern, $peer) !== 1) {
            $this->fail('invalid_peer');
        }

        return $peer;
    }

    /**
     * @param  array<string, mixed>  $body
     */
    public function readSendFrom(array $body): string
    {
        $field = $this->policy->sendFromField;

        return $this->cleanPeer($body[$field] ?? null);
    }

    /**
     * @param  list<array<string, mixed>>  $rows
     */
    public function insertMessages(array $rows): void
    {
        if ($rows === []) {
            return;
        }

        $this->policy->messageModelClass::query()->insert($rows);
    }

    /**
     * Peer rows in the room apart from one, with the display name: Meet reads
     * the name to tell a waiting (knocking) row from a participant.
     *
     * @return list<array{id: string, name: string}>
     */
    public function peersInRoomExcept(string $room, string $exceptPeerId): array
    {
        return array_values($this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', '!=', $exceptPeerId)
            ->get(['peer_id', 'name'])
            ->map(static fn ($row): array => [
                'id' => (string) $row->getAttribute('peer_id'),
                'name' => (string) $row->getAttribute('name'),
            ])
            ->all());
    }

    /** Display name on a peer row; null when there is no such row. */
    public function peerName(string $room, string $peerId): ?string
    {
        $row = $this->peerQuery()
            ->where('room', $room)
            ->where('peer_id', $peerId)
            ->first(['name']);

        return $row === null ? null : (string) $row->getAttribute('name');
    }

    /**
     * @return list<object{owner_user: mixed, name: mixed}>
     */
    public function peersInRoom(string $room, int $limit = 32, ?int $seenSince = null): array
    {
        return array_values($this->peerQuery()
            ->where('room', $room)
            ->when($seenSince !== null, static fn ($query) => $query->where('seen_at', '>=', $seenSince))
            ->limit($limit)
            ->get(['owner_user', 'name'])
            ->map(static function ($row): object {
                return (object) [
                    'owner_user' => $row->getAttribute('owner_user'),
                    'name' => $row->getAttribute('name'),
                ];
            })
            ->all());
    }

    private function trimMessages(string $room): void
    {
        $max = $this->policy->maxMessagesPerRoom;
        if ($max === null) {
            return;
        }

        $count = $this->messageQuery()->where('room', $room)->count();
        if ($count <= $max) {
            return;
        }

        $keepFromId = $this->messageQuery()
            ->where('room', $room)
            ->orderByDesc('id')
            ->offset($max - 1)
            ->value('id');

        if ($keepFromId !== null) {
            $this->messageQuery()
                ->where('room', $room)
                ->where('id', '<', $keepFromId)
                ->delete();
        }
    }

    /** @return Builder<Model> */
    private function peerQuery(): Builder
    {
        return $this->policy->peerModelClass::query();
    }

    /** @return Builder<Model> */
    private function messageQuery(): Builder
    {
        return $this->policy->messageModelClass::query();
    }

    private function fail(string $error, int $status = 400, ?string $message = null): never
    {
        $payload = ['error' => $error];
        if ($message !== null) {
            $payload['message'] = $message;
        }
        throw new RtcSignalingException($status, $payload);
    }
}
