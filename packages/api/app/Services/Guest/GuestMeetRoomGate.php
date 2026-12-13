<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\RealtimeApiException;
use App\Models\MeetReservation;
use App\Services\Meet\MeetChannelJoinPolicy;
use App\Services\Meet\MeetReservationService;

/**
 * Epic #2840 chunk B row 12: an invited guest (`origin = guest`) never holds an ad-hoc Meet
 * room of their own principal (`u:{username}`), and enters a room that belongs to no chat
 * channel only on a reservation whose owner principal they may claim (a Team or Project they
 * can write). Members and anonymous lobby guests are not touched here.
 *
 * Epic #2841 chunk E: in a channel room the invited guest or federated user is a signed-in
 * member only where they read the channel (the Project channel of a Project they collaborate
 * on). Every other named channel, Team channel and DM refuses them outright, the knock
 * included, so no member admits them into a Team conversation by accident. A meeting
 * channel's ad-hoc room code keeps the knock path it has for anonymous visitors.
 */
final class GuestMeetRoomGate
{
    public function __construct(
        private readonly ExternalUserGate $external,
        private readonly MeetReservationService $reservations,
        private readonly MeetChannelJoinPolicy $channels,
    ) {}

    /** `POST meetings/rooms`: refuses a guest reserving for their own principal. */
    public function assertMayReserve(string $username, string $ownerPrincipal): void
    {
        if ($ownerPrincipal === $this->reservations->actorPrincipal($username) && $this->external->isExternal($username)) {
            $this->refuse();
        }
    }

    /** `PATCH meetings/rooms/{roomId}`: keyed on the stored owner, not on the request. */
    public function assertMayManage(string $username, MeetReservation $row): void
    {
        $this->assertMayReserve($username, (string) $row->owner_principal);
    }

    /** Every `rooms/{roomId}/*` method of a meet room, before any peer row is written. */
    public function assertMayEnter(?string $username, string $room): void
    {
        if ($username === null || $username === '' || ! $this->external->isExternal($username)) {
            return;
        }
        $channel = $this->channels->resolveChannelForRoom($room);
        if ($channel !== null) {
            if ($this->channels->isChannelMember($username, $channel) || ! $this->channels->isGuestClosedRoom($room)) {
                return;
            }

            throw new RealtimeApiException(403, 'forbidden', 'Invited guests join only conversations of a Project they belong to.');
        }
        $row = $this->reservations->find($room);
        if ($row instanceof MeetReservation && $this->mayClaimOthers($username, (string) $row->owner_principal)) {
            return;
        }

        throw new RealtimeApiException(403, 'forbidden', 'Invited guests join only meetings of a Team or Project they belong to.');
    }

    /** A Team or Project principal the guest may write for; never their own `u:` principal. */
    private function mayClaimOthers(string $username, string $owner): bool
    {
        return $owner !== $this->reservations->actorPrincipal($username)
            && $this->reservations->canClaimOwnerPrincipal($username, $owner);
    }

    private function refuse(): never
    {
        throw new RealtimeApiException(403, 'forbidden', 'Invited guests cannot hold a meeting room of their own.');
    }
}
