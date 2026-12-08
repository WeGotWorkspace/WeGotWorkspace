<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\CalendarInstance;
use App\Models\Principal;
use App\Models\User;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\CalendarShareInvites;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Rtc\MeetVideoFramesGate;
use Illuminate\Testing\TestResponse;

/**
 * Shared identity fixtures for Meet API feature tests.
 */
trait MeetTestFixtures
{
    use WgwRoleFixtures;

    protected const MEET_ROOM_ID = 'abcd-efgh-jklm';

    protected function setUpMeetFixtures(): void
    {
        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->configureWgwJwtKeys();
        config(['wgw.auth_realm' => 'SabreDAV']);
        $this->setAppSetting('auth_realm', 'SabreDAV');
        $this->seedMeetRoleMatrix();
        // A release build, whatever VERSION the checkout carries: frames off (#2630).
        $this->pinMeetBuild('1.0.0');
    }

    /** The build the video frames gate sees (#2630): version, APP_ENV local, released constant. */
    protected function pinMeetBuild(string $version, bool $localEnvironment = false, bool $released = false): void
    {
        $this->app->instance(MeetVideoFramesGate::class, new MeetVideoFramesGate($version, $localEnvironment, $released));
    }

    protected function seedMeetRoleMatrix(): void
    {
        if (User::query()->where('username', 'bob')->exists()) {
            return;
        }

        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('carol', displayName: 'Carol');

        $alice = Principal::forUsername('alice');
        $this->assertNotNull($alice);
        $adminGroup = $this->seedWgwGroup(LegacyAdministratorsTeam::URI, 'Administrators');
        $this->addPrincipalToGroup($adminGroup, $alice);
        $this->grantAdminRole($alice);
    }

    protected function carolBearerToken(): string
    {
        return $this->issueBearerTokenFor('carol');
    }

    protected function meetRoomPath(string $suffix = ''): string
    {
        return '/api/v1/rooms/'.self::MEET_ROOM_ID.$suffix;
    }

    protected function meetStatusPath(?string $roomId = null): string
    {
        return '/api/v1/meetings/rooms/'.($roomId ?? self::MEET_ROOM_ID);
    }

    /**
     * @param  array{expiresAt?: string|null}  $extra
     */
    protected function reserveMeetRoom(
        string $roomId = self::MEET_ROOM_ID,
        string $ownerPrincipal = 'u:bob',
        ?string $token = null,
        array $extra = [],
    ): TestResponse {
        $body = ['room' => $roomId, 'ownerPrincipal' => $ownerPrincipal, ...$extra];

        return $this->withBearer($token ?? $this->userBearerToken())
            ->postJson('/api/v1/meetings/rooms', $body);
    }

    protected function withoutBearer(): static
    {
        return $this->withoutHeader('Authorization');
    }

    protected function provisionGroupCalendar(string $groupSlug, string $displayName = ''): CalendarInstance
    {
        $groupUri = AdminConstants::GROUP_PREFIX.$groupSlug;
        app(UserCalendarCollectionsProvisioner::class)
            ->ensureForGroupPrincipal($groupUri, $displayName !== '' ? $displayName : $groupSlug);

        $instance = CalendarInstance::query()
            ->where('principaluri', $groupUri)
            ->where('uri', CalendarCollectionUris::groupCalendarCalDavUri($groupSlug))
            ->first();
        $this->assertNotNull($instance);

        return $instance;
    }

    protected function shareGroupCalendar(CalendarInstance $ownerInstance, string $sharee, bool $write): void
    {
        $principalUri = (string) $ownerInstance->principaluri;
        $this->assertTrue(str_starts_with($principalUri, AdminConstants::GROUP_PREFIX));
        $groupSlug = substr($principalUri, strlen(AdminConstants::GROUP_PREFIX));

        // Epic #1915: only someone who shares a Team with the sharee may share with them.
        $sharer = 'meet-sharer';
        if (Principal::forUsername($sharer) === null) {
            $this->seedWgwUser($sharer);
        }
        $this->seedSharedTeam('meet-sharers', $sharer, $sharee);
        // Team membership is cached per request; forget it so the new member counts.
        $this->app->forgetScopedInstances();

        app(CalendarShareInvites::class)->apply(
            $ownerInstance,
            $groupSlug,
            [$sharee => $write ? ['mayWrite' => true] : ['mayRead' => true]],
            $sharer,
        );
    }

    /**
     * @param  list<string>|null  $caps  Advertised wire capabilities; null joins like an old client.
     * @return array{sessionKey: string, peerId: string}
     */
    protected function guestJoin(
        string $peerId,
        string $name = 'Guest',
        ?string $sessionKey = null,
        ?array $caps = null,
    ): array {
        $body = ['peerId' => $peerId, 'name' => $name];
        if ($sessionKey !== null) {
            $body['sessionKey'] = $sessionKey;
        }
        if ($caps !== null) {
            $body['caps'] = $caps;
        }

        $response = $this->postJson($this->meetRoomPath('/participants'), $body);
        $response->assertOk();

        return [
            'sessionKey' => (string) $response->json('sessionKey'),
            'peerId' => $peerId,
        ];
    }
}
