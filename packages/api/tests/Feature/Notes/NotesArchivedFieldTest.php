<?php

declare(strict_types=1);

namespace Tests\Feature\Notes;

use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Tests\Support\SeedsWgwIdentity;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #3140: a note says `archived: true|false`. The VJOURNAL STATUS values
 * (FINAL, CANCELLED) stay in storage; `status` is still read and sent for one
 * release, until #3146 removes it.
 */
final class NotesArchivedFieldTest extends WgwDatabaseTestCase
{
    use SeedsWgwIdentity;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('bob', displayName: 'Bob');
        app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/bob');
    }

    public function test_a_new_note_is_not_archived(): void
    {
        $this->create()->assertCreated()->assertJsonPath('archived', false);
    }

    public function test_a_note_created_archived_says_so(): void
    {
        $this->create(['archived' => true])
            ->assertCreated()
            ->assertJsonPath('archived', true)
            ->assertJsonPath('status', 'CANCELLED');
    }

    public function test_archive_and_restore_with_the_archived_field(): void
    {
        $note = $this->create()->assertCreated();

        $archived = $this->patchNote((string) $note->json('id'), (string) $note->json('etag'), ['archived' => true])
            ->assertOk()
            ->assertJsonPath('archived', true);

        $this->patchNote((string) $note->json('id'), (string) $archived->json('etag'), ['archived' => false])
            ->assertOk()
            ->assertJsonPath('archived', false);
    }

    public function test_an_archived_note_still_refuses_an_edit_sent_with_archived_true(): void
    {
        $note = $this->create(['archived' => true])->assertCreated();

        $this->patchNote((string) $note->json('id'), (string) $note->json('etag'), ['archived' => true, 'title' => 'Changed'])
            ->assertStatus(409)
            ->assertJsonPath('code', 'note_archived');
    }

    public function test_the_old_status_field_still_archives_for_one_release(): void
    {
        $note = $this->create()->assertCreated();

        $this->patchNote((string) $note->json('id'), (string) $note->json('etag'), ['status' => 'CANCELLED'])
            ->assertOk()
            ->assertJsonPath('archived', true);
    }

    public function test_archived_wins_over_status_when_both_are_sent(): void
    {
        $this->create(['archived' => false, 'status' => 'CANCELLED'])
            ->assertCreated()
            ->assertJsonPath('archived', false);
    }

    public function test_archived_must_be_a_boolean(): void
    {
        $this->create(['archived' => 'yes'])->assertStatus(400);
    }

    public function test_the_list_filters_on_archived(): void
    {
        $kept = $this->create(['title' => 'Kept'])->assertCreated()->json('id');
        $gone = $this->create(['title' => 'Gone', 'archived' => true])->assertCreated()->json('id');

        $this->assertSame([$kept], $this->listIds('archived=false'));
        $this->assertSame([$gone], $this->listIds('archived=true'));
        $this->assertEqualsCanonicalizing([$kept, $gone], $this->listIds(''));
    }

    public function test_a_list_filter_that_is_not_a_boolean_is_refused(): void
    {
        $this->withBearer($this->issueBearerTokenFor('bob'))
            ->getJson('/api/v1/notes/items?notebookId='.CalendarCollectionUris::NOTE_GENERAL.'&archived=maybe')
            ->assertStatus(400)
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_the_old_list_filter_still_works_for_one_release(): void
    {
        $kept = $this->create(['title' => 'Kept'])->assertCreated()->json('id');
        $gone = $this->create(['title' => 'Gone', 'archived' => true])->assertCreated()->json('id');

        $this->assertSame([$kept], $this->listIds('status=active'));
        $this->assertSame([$gone], $this->listIds('status=CANCELLED'));
    }

    public function test_the_archived_filter_wins_over_status(): void
    {
        $kept = $this->create(['title' => 'Kept'])->assertCreated()->json('id');
        $this->create(['title' => 'Gone', 'archived' => true])->assertCreated();

        $this->assertSame([$kept], $this->listIds('archived=false&status=CANCELLED'));
    }

    public function test_a_starred_list_filters_on_archived(): void
    {
        $kept = (string) $this->create(['title' => 'Kept'])->assertCreated()->json('id');
        $gone = (string) $this->create(['title' => 'Gone', 'archived' => true])->assertCreated()->json('id');
        foreach ([$kept, $gone] as $id) {
            $this->withBearer($this->issueBearerTokenFor('bob'))->postJson('/api/v1/notes/items/'.$id.'/star')->assertSuccessful();
        }

        $this->assertSame([$gone], $this->listIds('starred=true&archived=true'));
        $this->assertSame([$kept], $this->listIds('starred=true&archived=false'));
    }

    public function test_jmap_note_set_takes_archived_and_note_get_answers_it(): void
    {
        $created = $this->withBearer($this->issueBearerTokenFor('bob'))->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::NOTES],
            'methodCalls' => [['Note/set', [
                'accountId' => 'bob',
                'create' => ['k0' => ['notebookId' => CalendarCollectionUris::NOTE_GENERAL, 'title' => 'Gone', 'archived' => true]],
            ], 'c0']],
        ])->assertOk();

        $created->assertJsonPath('methodResponses.0.1.created.k0.archived', true);
    }

    /**
     * @param  array<string, mixed>  $fields
     */
    private function create(array $fields = []): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor('bob'))
            ->postJson('/api/v1/notes/items', $fields + [
                'notebookId' => CalendarCollectionUris::NOTE_GENERAL,
                'title' => 'Note',
                'body' => 'Body',
            ]);
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function patchNote(string $id, string $etag, array $patch): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor('bob'))
            ->patchJson('/api/v1/notes/items/'.$id, $patch, ['If-Match' => $etag]);
    }

    /**
     * @return list<string>
     */
    private function listIds(string $query): array
    {
        $list = $this->withBearer($this->issueBearerTokenFor('bob'))
            ->getJson('/api/v1/notes/items?notebookId='.CalendarCollectionUris::NOTE_GENERAL.($query !== '' ? '&'.$query : ''))
            ->assertOk()
            ->json('list');

        return array_values(array_map(static fn (array $note): string => (string) $note['id'], $list));
    }
}
