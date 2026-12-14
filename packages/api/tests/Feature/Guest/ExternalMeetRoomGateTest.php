<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Models\DriveShare;
use App\Models\DriveShareGrant;
use App\Models\GuestIdentity;
use App\Models\MeetReservation;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\GuestTestFixtures;
use Tests\Support\MeetTestFixtures;
use Tests\Support\RoomTestHelper;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840 chunk B row 12: an invited guest (`origin = guest`) never holds an ad-hoc Meet
 * room of their own, and enters a non-channel room only on a reservation they may claim.
 * Anonymous lobby guests, members and channel rooms keep today's rules.
 */
final class ExternalMeetRoomGateTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;
    use MeetTestFixtures;

    private GuestIdentity $guest;

    private string $guestToken;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpMeetFixtures();
        $this->guest = $this->seedGuest();
        $this->guestToken = $this->guestBearerToken($this->guest);
        $this->flushHeaders();
    }

    public function test_a_guest_cannot_reserve_a_room_for_their_own_principal(): void
    {
        $this->reserveMeetRoom(ownerPrincipal: 'u:'.$this->guest->username, token: $this->guestToken)
            ->assertForbidden();

        $this->assertSame(0, MeetReservation::query()->count());

        $this->reserveMeetRoom(token: $this->userBearerToken())->assertCreated();
    }

    public function test_a_guest_cannot_extend_a_room_stored_under_their_own_principal(): void
    {
        $expiresAt = CarbonImmutable::now()->addHour()->startOfSecond();
        $own = 'u:'.$this->guest->username;
        MeetReservation::query()->create([
            'id' => self::MEET_ROOM_ID,
            'owner_principal' => $own,
            'created_by' => $own,
            'expires_at' => $expiresAt,
        ]);

        $this->withBearer($this->guestToken)
            ->patchJson($this->meetStatusPath(), ['expiresAt' => $expiresAt->addDay()->toIso8601String()])
            ->assertForbidden();

        $row = MeetReservation::query()->findOrFail(self::MEET_ROOM_ID);
        $this->assertTrue($row->expires_at?->equalTo($expiresAt));
    }

    public function test_a_guest_cannot_signal_in_an_unreserved_or_own_room(): void
    {
        $this->guestJoinsAs('gina-peer')->assertForbidden();
        $this->withBearer($this->guestToken)->getJson($this->meetRoomPath('/events?peerId=gina-peer'))->assertForbidden();
        $this->withBearer($this->guestToken)->postJson($this->meetRoomPath('/relay'), ['peerId' => 'gina-peer'])->assertForbidden();
        $this->withBearer($this->guestToken)->postJson($this->meetRoomPath('/messages'), ['from' => 'gina-peer', 'text' => 'hi'])->assertForbidden();

        $own = 'u:'.$this->guest->username;
        MeetReservation::query()->create([
            'id' => self::MEET_ROOM_ID,
            'owner_principal' => $own,
            'created_by' => $own,
            'expires_at' => CarbonImmutable::now()->addHour(),
        ]);
        $this->guestJoinsAs('gina-peer')->assertForbidden();

        $this->assertSame(0, DB::connection('wgw')->table('meet_peers')->count());

        // A member still opens the same ad-hoc code.
        $this->withBearer($this->userBearerToken())
            ->postJson($this->meetRoomPath('/participants'), ['peerId' => 'bob-peer', 'name' => 'Bob'])
            ->assertOk();
    }

    public function test_a_guest_enters_a_room_reserved_for_a_principal_they_may_claim(): void
    {
        $calendar = $this->provisionGroupCalendar('proj', 'Project');
        $this->shareGroupCalendar($calendar, $this->guest->username, write: true);
        MeetReservation::query()->create([
            'id' => self::MEET_ROOM_ID,
            'owner_principal' => 'groups/proj',
            'created_by' => 'u:bob',
            'expires_at' => CarbonImmutable::now()->addHour(),
        ]);

        $this->guestJoinsAs('gina-peer')->assertOk();

        // A room for that principal is theirs to reserve (#2841 Project rooms).
        $this->reserveMeetRoom('proj-room-2', 'groups/proj', $this->guestToken)->assertCreated();
    }

    public function test_a_room_reserved_by_someone_else_is_closed_to_a_guest_who_may_not_claim_it(): void
    {
        $this->reserveMeetRoom(token: $this->userBearerToken())->assertCreated();
        $this->flushHeaders();

        $this->guestJoinsAs('gina-peer')->assertForbidden();
        $this->assertSame(0, DB::connection('wgw')->table('meet_peers')->count());
    }

    public function test_the_gate_leaves_a_doc_collab_room_alone(): void
    {
        $path = '/users/bob/docs/plan.md';
        // Until chunk C shows grants to guests (#1915), a Team keeps the grant visible here.
        $this->seedSharedTeam('collab', 'bob', $this->guest->username);
        $share = DriveShare::query()->create(['id' => (string) Str::uuid(), 'path' => $path, 'owner_username' => 'bob', 'kind' => 'member', 'default_access' => 'edit']);
        DriveShareGrant::query()->create(['id' => (string) Str::uuid(), 'share_id' => $share->id, 'grantee_type' => 'user', 'grantee_user' => $this->guest->username, 'access' => 'edit', 'status' => 'active']);

        $this->withBearer($this->guestToken)
            ->postJson('/api/v1/rooms/'.RoomTestHelper::fileRoomId($path).'/participants', ['name' => 'Gina'])
            ->assertOk();
    }

    private function guestJoinsAs(string $peerId): TestResponse
    {
        return $this->withBearer($this->guestToken)
            ->postJson($this->meetRoomPath('/participants'), ['peerId' => $peerId, 'name' => 'Gina']);
    }
}
