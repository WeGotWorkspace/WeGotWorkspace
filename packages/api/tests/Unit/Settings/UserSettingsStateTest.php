<?php

declare(strict_types=1);

namespace Tests\Unit\Settings;

use App\Services\Settings\UserSettingsReader;
use PHPUnit\Framework\TestCase;

/**
 * The `UserSettings` state (#3221) moves with what the user owns, not with the host a request
 * came in on.
 */
final class UserSettingsStateTest extends TestCase
{
    /** @var array<string, mixed> */
    private const OBJECT = [
        'id' => 'singleton',
        'username' => 'alice',
        'displayName' => 'Alice',
        'email' => 'alice@example.test',
        'groups' => [],
        'isAdmin' => false,
        'logoutUrl' => 'https://one.example.test/logout',
    ];

    public function test_the_logout_url_does_not_move_the_state(): void
    {
        $other = ['logoutUrl' => 'https://two.example.test/logout'] + self::OBJECT;

        $this->assertSame(UserSettingsReader::stateOf(self::OBJECT), UserSettingsReader::stateOf($other));
    }

    public function test_a_profile_change_moves_the_state(): void
    {
        $renamed = ['displayName' => 'Alice Writer'] + self::OBJECT;

        $this->assertNotSame(UserSettingsReader::stateOf(self::OBJECT), UserSettingsReader::stateOf($renamed));
    }
}
