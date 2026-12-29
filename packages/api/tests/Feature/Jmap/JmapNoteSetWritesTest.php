<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The web app's Notes writes over Note/set and Notebook/set: per-note
 * `wgw:ifMatch`, an idempotent create by UID, the old REST rules, the archive
 * guard, and a notebook delete that moves its notes (`wgw:moveNotesTo`).
 */
final class JmapNoteSetWritesTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    private const GENERAL = CalendarCollectionUris::NOTE_GENERAL;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('bob', displayName: 'Bob');
        app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/bob');
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed> the method's response arguments
     */
    private function jmapCall(string $method, array $args): array
    {
        $response = $this->send([[$method, ['accountId' => 'bob'] + $args, 'c0']]);
        $response->assertJsonPath('methodResponses.0.0', $method);

        return $response->json('methodResponses.0.1');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function send(array $calls): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor('bob'))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::NOTES],
            'methodCalls' => $calls,
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $fields
     * @return array<string, mixed>
     */
    private function createNote(array $fields = []): array
    {
        $set = $this->jmapCall('Note/set', ['create' => ['k0' => $fields + ['notebookId' => self::GENERAL, 'title' => 'Draft']]]);
        $this->assertSame([], $set['notCreated'] ?? []);

        return $set['created']['k0'];
    }

    /** @return array<string, mixed> */
    private function getNote(string $id): array
    {
        return $this->jmapCall('Note/get', ['ids' => [$id]])['list'][0];
    }

    public function test_update_with_current_if_match_applies_and_a_stale_one_refuses_only_that_note(): void
    {
        $fresh = $this->createNote(['title' => 'Fresh']);
        $stale = $this->createNote(['title' => 'Stale']);
        $this->jmapCall('Note/set', ['update' => [$stale['id'] => ['title' => 'Someone else']], 'wgw:ifMatch' => [$stale['id'] => $stale['etag']]]);
        $current = $this->getNote($stale['id'])['etag'];

        $set = $this->jmapCall('Note/set', [
            'update' => [
                $fresh['id'] => ['title' => 'Mine'],
                $stale['id'] => ['title' => 'Lost'],
            ],
            'wgw:ifMatch' => [$fresh['id'] => $fresh['etag'], $stale['id'] => $stale['etag']],
        ]);

        $this->assertArrayHasKey($fresh['id'], $set['updated']);
        $this->assertSame('wgw:etagMismatch', $set['notUpdated'][$stale['id']]['type']);
        $this->assertSame($current, $set['notUpdated'][$stale['id']]['wgw:etag']);
        $this->assertSame('Mine', $this->getNote($fresh['id'])['title']);
        $this->assertSame('Someone else', $this->getNote($stale['id'])['title']);
    }

    public function test_destroy_with_stale_if_match_is_refused_and_without_one_goes_through(): void
    {
        $note = $this->createNote();
        $this->jmapCall('Note/set', ['update' => [$note['id'] => ['title' => 'Edited']], 'wgw:ifMatch' => [$note['id'] => $note['etag']]]);

        $refused = $this->jmapCall('Note/set', ['destroy' => [$note['id']], 'wgw:ifMatch' => [$note['id'] => $note['etag']]]);
        $this->assertSame('wgw:etagMismatch', $refused['notDestroyed'][$note['id']]['type']);

        $destroyed = $this->jmapCall('Note/set', ['destroy' => [$note['id']]]);
        $this->assertSame([$note['id']], $destroyed['destroyed']);
    }

    public function test_if_match_must_map_ids_to_etags(): void
    {
        $response = $this->send([['Note/set', ['accountId' => 'bob', 'destroy' => ['x'], 'wgw:ifMatch' => ['etag']], 'c0']]);

        $response->assertJsonPath('methodResponses.0.0', 'error');
        $response->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
    }

    public function test_a_create_repeated_with_the_same_uid_returns_the_first_note(): void
    {
        $uid = (string) Str::uuid();
        $first = $this->createNote(['uid' => $uid, 'title' => 'Once']);
        $again = $this->createNote(['uid' => $uid, 'title' => 'Once']);

        $this->assertSame(strtolower($uid), $first['id']);
        $this->assertSame($first['id'], $again['id']);
        $ids = $this->jmapCall('Note/query', ['filter' => ['inNotebook' => self::GENERAL]])['ids'];
        $this->assertSame([$first['id']], $ids);
    }

    public function test_a_uid_held_in_another_notebook_is_already_exists(): void
    {
        $other = $this->jmapCall('Notebook/set', ['create' => ['n' => ['name' => 'Other']]])['created']['n']['id'];
        $uid = (string) Str::uuid();
        $this->createNote(['uid' => $uid]);

        $set = $this->jmapCall('Note/set', ['create' => ['k0' => ['notebookId' => $other, 'uid' => $uid]]]);

        $this->assertSame('alreadyExists', $set['notCreated']['k0']['type']);
    }

    public function test_star_and_unstar_need_no_etag(): void
    {
        $note = $this->createNote();

        $starred = $this->jmapCall('Note/set', ['update' => [$note['id'] => ['starred' => true]]]);
        $this->assertArrayHasKey($note['id'], $starred['updated']);
        $this->assertTrue($this->getNote($note['id'])['starred']);
        $this->assertSame($note['etag'], $this->getNote($note['id'])['etag'], 'a star does not write the note');

        $this->jmapCall('Note/set', ['update' => [$note['id'] => ['starred' => false]]]);
        $this->assertFalse($this->getNote($note['id'])['starred']);
    }

    public function test_move_tags_and_archive_in_one_update(): void
    {
        $other = $this->jmapCall('Notebook/set', ['create' => ['n' => ['name' => 'Projects']]])['created']['n']['id'];
        $note = $this->createNote(['categories' => ['work']]);

        $set = $this->jmapCall('Note/set', [
            'update' => [$note['id'] => ['notebookId' => $other, 'categoriesAdd' => ['urgent'], 'categoriesRemove' => ['work'], 'archived' => true]],
            'wgw:ifMatch' => [$note['id'] => $note['etag']],
        ]);

        $this->assertArrayHasKey($note['id'], $set['updated']);
        $got = $this->getNote($note['id']);
        $this->assertSame($other, $got['notebookId']);
        $this->assertSame(['urgent'], $got['categories']);
        $this->assertTrue($got['archived']);
    }

    public function test_an_archived_note_refuses_an_edit_with_note_archived(): void
    {
        $note = $this->createNote(['archived' => true]);

        $set = $this->jmapCall('Note/set', ['update' => [$note['id'] => ['title' => 'No']], 'wgw:ifMatch' => [$note['id'] => $note['etag']]]);

        $this->assertSame('wgw:noteArchived', $set['notUpdated'][$note['id']]['type']);
    }

    public function test_unknown_or_invalid_properties_are_refused_by_name(): void
    {
        $note = $this->createNote();

        $set = $this->jmapCall('Note/set', [
            'create' => [
                'a' => ['notebookId' => self::GENERAL, 'yjs' => [1, 2]],
                'b' => ['notebookId' => self::GENERAL, 'categories' => ['Not A Tag']],
                'c' => ['title' => 'No notebook'],
            ],
            'update' => [$note['id'] => ['categories' => ['x'], 'categoriesAdd' => ['y']]],
            'wgw:ifMatch' => [$note['id'] => $note['etag']],
        ]);

        $this->assertSame(['yjs'], $set['notCreated']['a']['properties']);
        $this->assertSame(['categories'], $set['notCreated']['b']['properties']);
        $this->assertSame(['notebookId'], $set['notCreated']['c']['properties']);
        $this->assertSame('invalidProperties', $set['notUpdated'][$note['id']]['type']);
    }

    public function test_notebook_destroy_moves_its_notes_with_move_notes_to(): void
    {
        $from = $this->jmapCall('Notebook/set', ['create' => ['n' => ['name' => 'Old']]])['created']['n']['id'];
        $note = $this->createNote(['notebookId' => $from]);

        $set = $this->jmapCall('Notebook/set', ['destroy' => [$from], 'wgw:moveNotesTo' => self::GENERAL]);

        $this->assertSame([$from], $set['destroyed']);
        $this->assertSame(self::GENERAL, $this->getNote($note['id'])['notebookId']);
    }

    public function test_notebook_destroy_takes_one_way_to_handle_its_notes(): void
    {
        $response = $this->send([['Notebook/set', [
            'accountId' => 'bob',
            'destroy' => ['x'],
            'onDestroyRemoveContents' => true,
            'wgw:moveNotesTo' => self::GENERAL,
        ], 'c0']]);

        $response->assertJsonPath('methodResponses.0.0', 'error');
        $response->assertJsonPath('methodResponses.0.1.type', 'invalidArguments');
    }

    public function test_notebook_create_and_update_refuse_unknown_properties(): void
    {
        $set = $this->jmapCall('Notebook/set', [
            'create' => ['n' => ['name' => 'Mine', 'role' => 'inbox']],
            'update' => [self::GENERAL => ['name' => '']],
        ]);

        $this->assertSame(['role'], $set['notCreated']['n']['properties']);
        $this->assertSame(['name'], $set['notUpdated'][self::GENERAL]['properties']);
    }
}
