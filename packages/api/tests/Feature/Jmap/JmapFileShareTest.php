<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\DriveShare;
use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The FileShare JMAP surface (#3223): owners see and change their shares, sharees see the
 * share they hold and may not change it, and anyone else sees nothing. `/changes` reports
 * a share that appears, changes or goes away for both sides.
 */
final class JmapFileShareTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_owner_gets_the_share_with_invites_and_the_sharee_gets_the_member_view(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $owned = $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0');
        $this->assertTrue($owned['isOwner']);
        $this->assertSame('/users/bob/report.md', $owned['path']);
        $this->assertSame([], $owned['invites']);
        $this->assertArrayHasKey('alice', $owned['shareWith']);

        $held = $this->fs('alice', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0');
        $this->assertFalse($held['isOwner']);
        $this->assertSame('/users/bob/report.md', $held['path']);
        $this->assertSame('report.md', $held['entry']['name']);
        $this->assertNull($held['shareWith'] ?? null, 'a sharee must not see who else holds the share');
    }

    public function test_an_outsider_sees_nothing(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $this->fs('carol', 'FileShare/get', ['ids' => [$shareId]])
            ->assertJsonPath('methodResponses.0.1.list', [])
            ->assertJsonPath('methodResponses.0.1.notFound', [$shareId]);
        $this->fs('carol', 'FileShare/get', ['ids' => null])->assertJsonPath('methodResponses.0.1.list', []);
        $this->fs('carol', 'FileShare/query', [])->assertJsonPath('methodResponses.0.1.ids', []);
        $this->fs('carol', 'FileSharePath/get', ['ids' => ['/users/bob/report.md']])
            ->assertJsonPath('methodResponses.0.1.list', [])
            ->assertJsonPath('methodResponses.0.1.notFound', ['/users/bob/report.md']);
    }

    public function test_query_splits_owned_and_held_shares(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $this->fs('bob', 'FileShare/query', ['filter' => ['isOwner' => true]])->assertJsonPath('methodResponses.0.1.ids', [$shareId]);
        $this->fs('bob', 'FileShare/query', ['filter' => ['isOwner' => false]])->assertJsonPath('methodResponses.0.1.ids', []);
        $this->fs('alice', 'FileShare/query', ['filter' => ['isOwner' => false]])->assertJsonPath('methodResponses.0.1.ids', [$shareId]);
        $this->fs('alice', 'FileShare/query', ['filter' => ['isOwner' => true]])->assertJsonPath('methodResponses.0.1.ids', []);
        $this->fs('bob', 'FileShare/query', ['filter' => ['path' => 'users/bob/report.md/']])->assertJsonPath('methodResponses.0.1.ids', [$shareId]);
        $window = $this->fs('bob', 'FileShare/query', ['position' => 0, 'limit' => 1]);
        $window->assertJsonPath('methodResponses.0.1.ids', [$shareId]);
        $window->assertJsonPath('methodResponses.0.1.total', 1);
        $beyond = $this->fs('bob', 'FileShare/query', ['position' => 1, 'limit' => 1]);
        $beyond->assertJsonPath('methodResponses.0.1.ids', []);
        $beyond->assertJsonPath('methodResponses.0.1.total', 1);
        $this->fs('bob', 'FileShare/queryChanges', ['sinceQueryState' => 'x'])->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_every_invitation_after_the_first_costs_one_rest_request(): void
    {
        $shareId = $this->shareBobsFileWithAlice();
        $key = md5(WgwApiRateLimiters::API.'user:bob');
        RateLimiter::clear($key);
        // The request itself spends the last hit; its first object rides on it.
        for ($i = 1; $i < WgwApiRateLimiters::API_REQUESTS_PER_MINUTE; $i++) {
            RateLimiter::hit($key, 60);
        }

        $set = $this->fs('bob', 'FileShareInvite/set', ['create' => [
            'first' => ['shareId' => $shareId, 'email' => 'gina@outside.example', 'access' => 'view'],
            'second' => ['shareId' => $shareId, 'email' => 'hugo@outside.example', 'access' => 'view'],
        ]]);
        $set->assertJsonPath('methodResponses.0.1.notCreated.second.type', 'rateLimit');
        $this->assertNotNull($set->json('methodResponses.0.1.created.first.id'));
        $this->assertNull($set->json('methodResponses.0.1.created.second'));
        RateLimiter::clear($key);

        $invites = $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0.invites');
        $this->assertCount(1, $invites);
    }

    public function test_a_sharee_may_not_change_revoke_or_invite_on_the_share(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $set = $this->fs('alice', 'FileShare/set', [
            'update' => [$shareId => ['defaultAccess' => 'edit']],
            'destroy' => [$shareId],
        ]);
        $set->assertJsonPath('methodResponses.0.1.notUpdated.'.$shareId.'.type', 'forbidden');
        $set->assertJsonPath('methodResponses.0.1.notDestroyed.'.$shareId.'.type', 'forbidden');

        $this->fs('alice', 'FileShareInvite/set', ['create' => ['i' => ['shareId' => $shareId, 'email' => 'gina@outside.example', 'access' => 'view']]])
            ->assertJsonPath('methodResponses.0.1.notCreated.i.type', 'forbidden');

        $this->assertSame('view', $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0.defaultAccess'));
    }

    public function test_an_outsider_may_not_change_revoke_or_invite_on_the_share(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $set = $this->fs('carol', 'FileShare/set', [
            'update' => [$shareId => ['defaultAccess' => 'edit', 'shareWith/carol' => ['access' => 'edit']]],
            'destroy' => [$shareId],
        ]);
        $set->assertJsonPath('methodResponses.0.1.notUpdated.'.$shareId.'.type', 'notFound');
        $set->assertJsonPath('methodResponses.0.1.notDestroyed.'.$shareId.'.type', 'notFound');

        $this->fs('carol', 'FileShareInvite/set', ['create' => ['i' => ['shareId' => $shareId, 'email' => 'gina@outside.example', 'access' => 'view']]])
            ->assertJsonPath('methodResponses.0.1.notCreated.i.type', 'notFound');

        $this->fs('carol', 'FileShare/get', ['ids' => [$shareId]])->assertJsonPath('methodResponses.0.1.notFound', [$shareId]);
    }

    public function test_nobody_shares_a_path_they_do_not_own(): void
    {
        $this->seedPrivateFile('bob', 'report.md');

        $this->fs('carol', 'FileShare/set', ['create' => ['s' => [
            'path' => '/users/bob/report.md',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['carol' => ['access' => 'edit']],
        ]]])->assertJsonPath('methodResponses.0.1.created', null)
            ->assertJsonPath('methodResponses.0.1.notCreated.s.type', fn (string $type) => in_array($type, ['forbidden', 'notFound'], true));
    }

    public function test_invites_are_created_resent_and_revoked_by_the_owner_only(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $created = $this->fs('bob', 'FileShareInvite/set', ['create' => ['i' => ['shareId' => $shareId, 'email' => 'gina@outside.example', 'access' => 'view']]]);
        $inviteId = (string) $created->json('methodResponses.0.1.created.i.id');
        $this->assertNotSame('', $inviteId);
        $created->assertJsonPath('methodResponses.0.1.created.i.shareId', $shareId);

        $this->fs('alice', 'FileShareInvite/set', ['update' => [$inviteId => ['resend' => true]], 'destroy' => [$inviteId]])
            ->assertJsonPath('methodResponses.0.1.notUpdated.'.$inviteId.'.type', 'forbidden')
            ->assertJsonPath('methodResponses.0.1.notDestroyed.'.$inviteId.'.type', 'forbidden');
        $this->fs('carol', 'FileShareInvite/set', ['destroy' => [$inviteId]])
            ->assertJsonPath('methodResponses.0.1.notDestroyed.'.$inviteId.'.type', 'notFound');

        $invites = $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0.invites');
        $this->assertSame([$inviteId], array_column($invites, 'id'));

        $this->fs('bob', 'FileShareInvite/set', ['update' => [$inviteId => ['resend' => true]]])
            ->assertJsonPath('methodResponses.0.1.updated.'.$inviteId.'.id', $inviteId);
        $this->fs('bob', 'FileShareInvite/set', ['destroy' => [$inviteId]])
            ->assertJsonPath('methodResponses.0.1.destroyed', [$inviteId]);
        $this->assertSame([], $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0.invites'));
    }

    public function test_a_stale_updated_at_is_a_state_mismatch(): void
    {
        $shareId = $this->shareBobsFileWithAlice();

        $this->fs('bob', 'FileShare/set', ['update' => [$shareId => ['updatedAt' => '2001-01-01T00:00:00Z', 'defaultAccess' => 'edit']]])
            ->assertJsonPath('methodResponses.0.1.notUpdated.'.$shareId.'.type', 'stateMismatch');
    }

    public function test_changes_report_a_share_appearing_changing_and_going_away_for_both_sides(): void
    {
        $this->seedPrivateFile('bob', 'report.md');
        $bobBefore = $this->state('bob');
        $aliceBefore = $this->state('alice');
        $carolBefore = $this->state('carol');

        $set = $this->fs('bob', 'FileShare/set', ['create' => ['s' => [
            'path' => '/users/bob/report.md',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'view']],
        ]]]);
        $shareId = (string) $set->json('methodResponses.0.1.created.s.id');
        $set->assertJsonPath('methodResponses.0.1.oldState', $bobBefore);
        $this->assertNotSame($bobBefore, $set->json('methodResponses.0.1.newState'));

        $this->assertChanges('bob', $bobBefore, created: [$shareId]);
        $this->assertChanges('alice', $aliceBefore, created: [$shareId]);
        $this->assertSame($carolBefore, $this->state('carol'), 'an outsider must not see the write');

        $bobMid = $this->state('bob');
        $aliceMid = $this->state('alice');
        $updatedAt = $this->fs('bob', 'FileShare/get', ['ids' => [$shareId]])->json('methodResponses.0.1.list.0.updatedAt');
        $this->fs('bob', 'FileShare/set', ['update' => [$shareId => ['updatedAt' => $updatedAt, 'shareWith/alice' => ['access' => 'edit']]]])
            ->assertJsonPath('methodResponses.0.1.updated.'.$shareId.'.id', $shareId);
        $this->assertChanges('bob', $bobMid, updated: [$shareId]);
        $this->assertChanges('alice', $aliceMid, updated: [$shareId]);

        $bobLate = $this->state('bob');
        $aliceLate = $this->state('alice');
        $this->fs('bob', 'FileShare/set', ['destroy' => [$shareId]])->assertJsonPath('methodResponses.0.1.destroyed', [$shareId]);
        $this->assertChanges('bob', $bobLate, destroyed: [$shareId]);
        $this->assertChanges('alice', $aliceLate, destroyed: [$shareId]);
        $this->assertSame($carolBefore, $this->state('carol'));
    }

    public function test_another_users_account_is_not_found(): void
    {
        $this->shareBobsFileWithAlice();
        $carol = $this->issueBearerTokenFor('carol');

        foreach ([
            ['FileShare/get', ['ids' => null]],
            ['FileShare/changes', ['sinceState' => 'fs1-'.str_repeat('0', 32)]],
            ['FileShare/query', []],
            ['FileShare/set', ['destroy' => ['x']]],
            ['FileShareInvite/set', ['destroy' => ['x']]],
            ['FileSharePath/get', ['ids' => ['/users/bob/report.md']]],
        ] as [$method, $args]) {
            $this->withBearer($carol)->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::FILESHARE],
                'methodCalls' => [[$method, ['accountId' => 'bob'] + $args, 'c']],
            ])->assertOk()
                ->assertJsonPath('methodResponses.0.0', 'error')
                ->assertJsonPath('methodResponses.0.1.type', 'accountNotFound');
        }
    }

    public function test_an_unknown_state_cannot_calculate_changes(): void
    {
        $this->fs('bob', 'FileShare/changes', ['sinceState' => 'fs1-'.str_repeat('0', 32)])
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_the_capability_follows_the_files_app_setting(): void
    {
        $session = fn () => $this->withBearer($this->issueBearerTokenFor('bob'))->getJson('/api/v1/jmap/session')->assertOk()->json('capabilities');
        $this->assertArrayHasKey(JmapCapabilities::FILESHARE, $session());

        $this->setAppSetting(WgwSettings::FILES_ENABLED, false);
        $this->assertArrayNotHasKey(JmapCapabilities::FILESHARE, $session());
    }

    public function test_the_state_costs_the_same_queries_for_few_and_many_shares(): void
    {
        $queries = function (int $shares): int {
            for ($i = DriveShare::query()->count(); $i < $shares; $i++) {
                $this->seedPrivateFile('bob', "file-$i.md");
                $this->fs('bob', 'FileShare/set', ['create' => ['s' => [
                    'path' => "/users/bob/file-$i.md",
                    'kind' => 'member',
                    'defaultAccess' => 'view',
                    'shareWith' => ['alice' => ['access' => 'view'], 'groups/team' => ['access' => 'view']],
                ]]])->assertJsonPath('methodResponses.0.1.notCreated', null);
            }
            $token = $this->issueBearerTokenFor('bob');
            DB::connection('wgw')->flushQueryLog();
            DB::connection('wgw')->enableQueryLog();
            $this->withBearer($token)->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::FILESHARE],
                'methodCalls' => [['FileShare/get', ['accountId' => 'bob', 'ids' => []], 'c']],
            ])->assertOk();
            $count = count(DB::connection('wgw')->getQueryLog());
            DB::connection('wgw')->disableQueryLog();

            return $count;
        };

        $this->assertSame($queries(2), $queries(6), 'the FileShare state must not read once per share');
    }

    private function shareBobsFileWithAlice(): string
    {
        $this->seedPrivateFile('bob', 'report.md');

        return (string) $this->fs('bob', 'FileShare/set', ['create' => ['s' => [
            'path' => '/users/bob/report.md',
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => ['alice' => ['access' => 'view']],
        ]]])->assertOk()->json('methodResponses.0.1.created.s.id');
    }

    private function state(string $user): string
    {
        return (string) $this->fs($user, 'FileShare/get', ['ids' => []])->json('methodResponses.0.1.state');
    }

    /**
     * @param  list<string>  $created
     * @param  list<string>  $updated
     * @param  list<string>  $destroyed
     */
    private function assertChanges(string $user, string $since, array $created = [], array $updated = [], array $destroyed = []): void
    {
        $changes = $this->fs($user, 'FileShare/changes', ['sinceState' => $since])->assertOk()->json('methodResponses.0.1');
        $this->assertSame('FileShare/changes', $this->lastMethod, "$user: changes failed: ".json_encode($changes));
        $this->assertSame([$created, $updated, $destroyed], [$changes['created'], $changes['updated'], $changes['destroyed']], "$user changes since $since");
        $this->assertSame($since, $changes['oldState']);
    }

    private string $lastMethod = '';

    /**
     * @param  array<string, mixed>  $args
     * @return TestResponse<Response>
     */
    private function fs(string $user, string $method, array $args): TestResponse
    {
        $response = $this->withBearer($this->issueBearerTokenFor($user))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILESHARE],
            'methodCalls' => [[$method, ['accountId' => $user] + $args, 'c']],
        ])->assertOk();
        $this->lastMethod = (string) $response->json('methodResponses.0.0');

        return $response;
    }
}
