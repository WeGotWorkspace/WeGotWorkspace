<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Auth\AuthTokenService;
use App\Services\Jmap\JmapCapabilities;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Chat writes over JMAP for people from outside (#2840, #2841): the same
 * answers as the REST writes. A guest with no Project has no DMs and no
 * channels; a Project collaborator messages the Project's Team members and
 * loses the DM when they leave the Project.
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1,
 * carol team admin of t2.
 */
final class JmapChatSetGuestTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;
    use ProjectsWorld;

    private string $guest;

    protected function setUp(): void
    {
        parent::setUp();
        $this->guest = $this->seedGuest('gina@outside.example', 'Gina Outside')->username;
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_guest_without_a_project_opens_no_dm_and_creates_no_channel(): void
    {
        $set = $this->chatSet($this->guest, 'ChatChannel/set', ['create' => [
            'dm' => ['kind' => 'dm', 'principal' => 'dave'],
            'channel' => ['kind' => 'channel', 'name' => 'Mine'],
        ]]);
        $this->assertSame('forbidden', $set['notCreated']['dm']['type']);
        $this->assertSame('forbidden', $set['notCreated']['channel']['type']);

        // The same refusals REST gives.
        $this->as($this->guest)->postJson('/api/v1/chat/dms', ['principal' => 'dave'])->assertForbidden();
        $this->as($this->guest)->postJson('/api/v1/chat/channels', ['kind' => 'channel', 'name' => 'Mine'])->assertForbidden();
    }

    public function test_a_collaborator_messages_a_team_member_until_they_leave_the_project(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->as('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $this->guest])->assertCreated();

        $dm = $this->chatSet('dave', 'ChatChannel/set', ['create' => ['dm' => ['kind' => 'dm', 'principal' => $this->guest]]])['created']['dm'];
        $channelId = (string) $dm['id'];
        $fromGuest = $this->chatSet($this->guest, 'ChatChannel/set', ['create' => ['dm' => ['kind' => 'dm', 'principal' => 'dave']]]);
        $this->assertSame($channelId, $fromGuest['created']['dm']['id']);
        // ChatChannel/query lists what ChatChannel/get reads: the DM for its two members only.
        $this->assertSame([$channelId], $this->chatSet($this->guest, 'ChatChannel/query', ['filter' => ['kind' => 'dm']])['ids']);
        $this->assertNotContains($channelId, $this->chatSet('carol', 'ChatChannel/query', [])['ids']);

        $sent = $this->chatSet($this->guest, 'ChatMessage/set', ['create' => ['m' => [
            'channelId' => $channelId, 'id' => '01JZ0000000000000000000030', 'body' => 'Hi Dave',
        ]]]);
        $this->assertSame('Hi Dave', $sent['created']['m']['body']);

        // Another Team's admin is a stranger to the collaborator, and the collaborator to them.
        $stranger = $this->chatSet('carol', 'ChatChannel/set', ['create' => ['dm' => ['kind' => 'dm', 'principal' => $this->guest]]]);
        $this->assertSame(['principal'], $stranger['notCreated']['dm']['properties']);
        $notMine = $this->chatSet('carol', 'ChatMessage/set', ['create' => ['m' => [
            'channelId' => $channelId, 'id' => '01JZ0000000000000000000031', 'body' => 'let me in',
        ]]]);
        $this->assertSame('notFound', $notMine['notCreated']['m']['type']);

        $this->as('bob')->deleteJson('/api/v1/projects/'.$project['id'].'/collaborators/'.$this->guest)->assertNoContent();
        $after = $this->chatSet($this->guest, 'ChatMessage/set', ['create' => ['m' => [
            'channelId' => $channelId, 'id' => '01JZ0000000000000000000032', 'body' => 'still there?',
        ]]]);
        $this->assertSame('notFound', $after['notCreated']['m']['type']);
        $listed = $this->chatSet($this->guest, 'ChatChannel/query', ['filter' => ['room' => $channelId]]);
        $this->assertSame([[], 0], [$listed['ids'], $listed['total']]);
    }

    public function test_a_guest_without_a_project_lists_no_channel(): void
    {
        $this->chatSet('bob', 'ChatChannel/set', ['create' => ['c' => ['kind' => 'channel', 'name' => 'Team only']]]);

        $listed = $this->chatSet($this->guest, 'ChatChannel/query', ['position' => 0, 'limit' => 50]);
        $this->assertSame([[], 0], [$listed['ids'], $listed['total']]);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function chatSet(string $username, string $method, array $args): array
    {
        $response = $this->as($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CHAT],
            'methodCalls' => [[$method, ['accountId' => $username, ...$args], 'c0']],
        ])->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        /** @var array<string, mixed> */
        return $response->json('methodResponses.0.1');
    }

    /** Guests included: they sign in without a password. */
    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }
}
