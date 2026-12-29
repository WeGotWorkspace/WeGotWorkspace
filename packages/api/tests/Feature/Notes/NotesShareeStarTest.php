<?php

declare(strict_types=1);

namespace Tests\Feature\Notes;

use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Jmap\JmapCapabilities;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * A star is per user: someone a notebook is shared with may star its notes
 * like their own, without changing the note or what anyone else sees.
 */
final class NotesShareeStarTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    private string $notebookId;

    private string $noteId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        foreach (['bob' => 'Bob', 'alice' => 'Alice', 'carol' => 'Carol'] as $username => $name) {
            $this->seedWgwUser($username, displayName: $name);
            app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/'.$username);
        }

        $this->notebookId = (string) $this->asUser('bob')
            ->postJson('/api/v1/notes/notebooks', ['name' => 'Team Notes'])
            ->assertCreated()
            ->json('id');
        $this->noteId = (string) $this->asUser('bob')->postJson('/api/v1/notes/items', [
            'notebookId' => $this->notebookId,
            'title' => 'Plan',
            'body' => 'body',
        ])->assertCreated()->json('id');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    public function test_a_view_only_sharee_can_star_and_unstar_for_themselves(): void
    {
        $this->shareWithAlice();

        $this->asUser('alice')->postJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNoContent();

        $this->assertSame([$this->noteId], $this->starredIds('alice'));
        $this->asUser('alice')->getJson('/api/v1/notes/items/'.$this->noteId)
            ->assertOk()
            ->assertJsonPath('starred', true);

        $this->asUser('alice')->deleteJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNoContent();

        $this->assertSame([], $this->starredIds('alice'));
    }

    public function test_a_sharee_star_is_invisible_to_the_owner(): void
    {
        $this->shareWithAlice();

        $this->asUser('alice')->postJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNoContent();

        $this->assertSame([], $this->starredIds('bob'));
        $this->asUser('bob')->getJson('/api/v1/notes/items/'.$this->noteId)
            ->assertOk()
            ->assertJsonPath('starred', false);
    }

    public function test_a_caller_without_access_cannot_star_or_unstar(): void
    {
        $this->shareWithAlice();

        $this->asUser('carol')->postJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNotFound();
        $this->asUser('carol')->deleteJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNotFound();

        $this->assertSame([], $this->starredIds('carol'));
    }

    public function test_losing_access_hides_the_star_and_regaining_access_shows_it_again(): void
    {
        $this->shareWithAlice();
        $this->asUser('alice')->postJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNoContent();

        $this->asUser('bob')->patchJson('/api/v1/notes/notebooks/'.$this->notebookId, [
            'shareWith' => ['alice' => null],
        ])->assertOk();

        $this->assertSame([], $this->starredIds('alice'));

        $this->shareWithAlice();

        $this->assertSame([$this->noteId], $this->starredIds('alice'));
    }

    public function test_dismissing_the_share_hides_the_star_and_restoring_it_shows_it_again(): void
    {
        $this->shareWithAlice();
        $this->asUser('alice')->postJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNoContent();
        $sharedId = (string) collect($this->asUser('alice')->getJson('/api/v1/notes/notebooks')->assertOk()->json('list'))
            ->firstWhere('name', 'Team Notes')['id'];

        $this->asUser('alice')->deleteJson('/api/v1/notes/notebooks/'.$sharedId)->assertNoContent();

        $this->assertSame([], $this->starredIds('alice'));
        $this->asUser('alice')->deleteJson('/api/v1/notes/items/'.$this->noteId.'/star')->assertNotFound();

        $this->asUser('alice')->patchJson('/api/v1/notes/notebooks/'.$sharedId, ['isSubscribed' => true])->assertOk();

        $this->assertSame([$this->noteId], $this->starredIds('alice'));
    }

    public function test_over_jmap_a_view_only_sharee_stars_but_cannot_edit_and_a_stranger_reaches_nothing(): void
    {
        $this->shareWithAlice();

        $star = $this->noteSet('alice', ['update' => [$this->noteId => ['starred' => true]]]);
        $this->assertArrayHasKey($this->noteId, (array) ($star['updated'] ?? []));
        $this->assertSame([$this->noteId], $this->starredIds('alice'));
        $this->assertSame([], $this->starredIds('bob'));

        $edit = $this->noteSet('alice', ['update' => [$this->noteId => ['title' => 'Changed']]]);
        $this->assertSame('forbidden', $edit['notUpdated'][$this->noteId]['type'] ?? null);
        $destroy = $this->noteSet('alice', ['destroy' => [$this->noteId]]);
        $this->assertSame('forbidden', $destroy['notDestroyed'][$this->noteId]['type'] ?? null);

        $stranger = $this->noteSet('carol', ['update' => [$this->noteId => ['starred' => true]]]);
        $this->assertSame('notFound', $stranger['notUpdated'][$this->noteId]['type'] ?? null);
        $this->assertSame([], $this->starredIds('carol'));
        $this->asUser('bob')->getJson('/api/v1/notes/items/'.$this->noteId)->assertOk()
            ->assertJsonPath('title', 'Plan');
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function noteSet(string $username, array $args): array
    {
        return (array) $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::NOTES],
            'methodCalls' => [['Note/set', ['accountId' => $username] + $args, 'c0']],
        ])->assertOk()->assertJsonPath('methodResponses.0.0', 'Note/set')->json('methodResponses.0.1');
    }

    private function shareWithAlice(): void
    {
        $this->asUser('bob')->patchJson('/api/v1/notes/notebooks/'.$this->notebookId, [
            'shareWith' => ['alice' => ['mayReadItems' => true]],
        ])->assertOk();
    }

    /**
     * @return list<string>
     */
    private function starredIds(string $username): array
    {
        $list = $this->asUser($username)->getJson('/api/v1/notes/items?starred=true')->assertOk()->json('list');

        return array_values(array_map(static fn (array $note): string => (string) $note['id'], (array) $list));
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($this->issueBearerTokenFor($username));
    }
}
