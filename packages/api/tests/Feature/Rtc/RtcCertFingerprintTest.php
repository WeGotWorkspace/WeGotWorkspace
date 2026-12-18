<?php

declare(strict_types=1);

namespace Tests\Feature\Rtc;

use App\Models\MeetPeer;
use Tests\Support\MeetTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The certificate fingerprint a browser joins with (#2546): stored only in the exact `sha-256`
 * shape, written only by the peer's own join, and returned on the roster as `fp`.
 */
final class RtcCertFingerprintTest extends WgwDatabaseTestCase
{
    use MeetTestFixtures;

    private const FP = 'sha-256 AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpMeetFixtures();
    }

    public function test_join_stores_only_a_well_formed_fingerprint(): void
    {
        $token = $this->userBearerToken();
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'host-peer',
            'name' => 'Host',
            'fp' => self::FP,
        ])->assertOk();
        $this->withoutBearer()->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'guest-peer',
            'name' => 'Guest',
            'fp' => self::FP."\nfree text",
        ])->assertOk();

        $this->assertSame(self::FP, $this->storedFp('host-peer'));
        $this->assertSame('', $this->storedFp('guest-peer'));
    }

    public function test_the_roster_returns_fp_to_members_and_guests(): void
    {
        $token = $this->userBearerToken();
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'host-peer',
            'name' => 'Host',
            'fp' => self::FP,
        ])->assertOk();

        $guest = $this->withoutBearer()->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'guest-peer',
            'name' => 'Guest',
        ]);
        $guest->assertOk();
        $host = collect($guest->json('peers'))->firstWhere('id', 'host-peer');

        $this->assertSame(self::FP, $host['fp'] ?? null);
        $this->assertArrayNotHasKey('user', $host);
    }

    public function test_a_join_without_fp_leaves_it_off_the_roster(): void
    {
        $token = $this->userBearerToken();
        $this->withBearer($token)->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'host-peer',
            'name' => 'Host',
        ])->assertOk();

        $guest = $this->withoutBearer()->postJson($this->meetRoomPath('/participants'), [
            'peerId' => 'guest-peer',
            'name' => 'Guest',
        ]);
        $host = collect($guest->json('peers'))->firstWhere('id', 'host-peer');

        $this->assertArrayNotHasKey('fp', $host);
    }

    private function storedFp(string $peerId): string
    {
        return (string) MeetPeer::query()->where('peer_id', $peerId)->value('fp');
    }
}
