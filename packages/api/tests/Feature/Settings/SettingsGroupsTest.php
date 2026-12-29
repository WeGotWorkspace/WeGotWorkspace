<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use Tests\Support\SettingsOverJmap;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class SettingsGroupsTest extends WgwDatabaseTestCase
{
    use SettingsOverJmap;
    use SettingsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpSettingsFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownSettingsFixtures();
        parent::tearDown();
    }

    public function test_user_settings_include_group_memberships_for_member(): void
    {
        $groups = $this->userSettings($this->userBearerToken(), 'bob')['groups'];

        $ids = array_column($groups, 'id');
        $this->assertContains('principals/groups/team', $ids);
        $this->assertContains('principals/groups/support', $ids);

        $teamGroup = collect($groups)->firstWhere('id', 'principals/groups/team');
        $this->assertSame('Team', $teamGroup['displayName'] ?? null);
    }

    public function test_user_settings_exclude_groups_user_does_not_belong_to(): void
    {
        $ids = array_column($this->userSettings($this->carolBearerToken(), 'carol')['groups'], 'id');
        $this->assertNotContains('principals/groups/team', $ids);
        $this->assertNotContains('principals/groups/support', $ids);
    }
}
