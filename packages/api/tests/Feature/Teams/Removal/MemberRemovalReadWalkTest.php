<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Services\Teams\TeamMembershipReader;
use Illuminate\Support\Facades\Cache;
use Tests\Support\Projects\ProjectsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: one Team (T1) with A = bob (team admin), B = dave and a Team-owned Project, and C = fred
 * who joins later and is removed. The walk checks every read surface, app by app: DAV
 * (CalDAV, CardDAV, WebDAV), JMAP, REST and search. A key is "true" when the content is reachable.
 */
final class MemberRemovalReadWalkTest extends WgwDatabaseTestCase
{
    use ProjectsOverJmap;
    use ReadsTeamContent;
    use TeamRemovalWorld;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedContentBeforeC();
    }

    public function test_c_added_later_sees_what_was_made_before_c_joined(): void
    {
        $this->assertAll(false, $this->allReads('fred'), 'before joining');

        $this->addToTeam('fred');

        $this->assertAll(true, $this->allReads('fred'), 'after joining');
        $this->assertAll(true, $this->allReads('dave'), 'B after C joined');
    }

    public function test_removing_c_refuses_c_on_every_read_surface_and_leaves_the_others_alone(): void
    {
        $this->addToTeam('fred');
        $this->assertAll(true, $this->allReads('fred'), 'member');

        $this->removeFromTeam('fred');

        $this->assertAll(false, $this->allReads('fred'), 'removed');
        // Right away is not enough: a cache that outlives the removal would show up once it is rebuilt or kept.
        Cache::flush();
        $this->app->forgetScopedInstances();
        app(TeamMembershipReader::class)->forget();
        $this->assertAll(false, $this->allReads('fred'), 'removed, after the caches were cleared');
        $this->assertAll(true, $this->allReads('dave'), 'B after C left');
        $this->assertAll(true, $this->allReads('bob'), 'A after C left');
        $this->assertAll(false, $this->allReads('erin'), 'a stranger');
    }

    public function test_archiving_the_project_hides_its_content_from_everyone_and_keeps_the_teams(): void
    {
        $this->addToTeam('fred');
        $this->removeFromTeam('fred');

        $this->asUser('bob')->projects()->archive($this->project['id'])->assertOk();

        foreach (['bob', 'dave', 'fred', 'erin'] as $user) {
            $this->assertAll(false, $this->projectReads($user), 'archived, '.$user);
        }
        foreach (['bob', 'dave'] as $user) {
            $this->assertAll(true, $this->teamReads($user), 'archived, the Team asset of '.$user);
        }
        $this->assertAll(false, $this->teamReads('fred'), 'archived, the Team asset of the removed member');
    }

    public function test_purging_the_project_leaves_nothing_reachable_and_the_slug_is_free(): void
    {
        $this->asUser('bob')->projects()->archive($this->project['id'])->assertOk();
        $this->asUser('bob')->projects()->purge($this->project['id'])->assertNoContent();

        foreach (['bob', 'dave', 'fred', 'erin'] as $user) {
            $reads = $this->projectReads($user);
            // The folder lands in the Drive trash of the team admin who purged it.
            unset($reads['jmap: file nodes']);
            $this->assertAll(false, $reads, 'purged, '.$user);
        }
        $this->assertAll(true, $this->teamReads('dave'), 'purged, the Team asset');

        $again = $this->createProject('bob', 't1', 'Launch');
        $this->assertSame('launch', $again['slug']);
        $this->assertNotSame($this->project['id'], $again['id']);
    }

    public function test_deleting_the_team_leaves_nothing_reachable_to_former_members(): void
    {
        $this->addToTeam('fred');
        $this->asUser('alice')->deleteJson('/api/v1/admin/groups/t1')->assertOk();

        foreach (['bob', 'dave', 'fred'] as $user) {
            $this->assertAll(false, $this->allReads($user), 'team deleted, '.$user);
        }
    }

    /** @return array<string, bool> */
    private function allReads(string $user): array
    {
        return $this->prefixed('dav', $this->davReads($user)) + $this->prefixed('rest', $this->restReads($user)) + $this->prefixed('jmap', $this->jmapReads($user));
    }

    /** @return array<string, bool> */
    private function projectReads(string $user): array
    {
        return array_filter($this->allReads($user), fn (string $key): bool => ! $this->isTeamKey($key), ARRAY_FILTER_USE_KEY);
    }

    /** @return array<string, bool> */
    private function teamReads(string $user): array
    {
        return array_filter($this->allReads($user), fn (string $key): bool => $this->isTeamKey($key), ARRAY_FILTER_USE_KEY);
    }

    /** What belongs to the Team and outlives the Project: its address book and its calendar in the DAV home. */
    private function isTeamKey(string $key): bool
    {
        return str_contains($key, 'contact') || str_contains($key, 'address book') || str_contains($key, 'home lists');
    }

    /**
     * @param  array<string, bool>  $reads
     * @return array<string, bool>
     */
    private function prefixed(string $surface, array $reads): array
    {
        $out = [];
        foreach ($reads as $key => $seen) {
            $out[$surface.': '.$key] = $seen;
        }

        return $out;
    }
}
