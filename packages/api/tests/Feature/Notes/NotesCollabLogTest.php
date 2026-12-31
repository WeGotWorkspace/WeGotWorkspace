<?php

declare(strict_types=1);

namespace Tests\Feature\Notes;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\CollabEpoch;
use App\Models\CollabUpdateLogEntry;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Notes\Conversion\NoteJournalConverter;
use Illuminate\Testing\TestResponse;
use Tests\Support\SendsCollabLog;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2446 chunk A: the collab log of a note (body and title), keyed by its
 * calendar object.
 */
final class NotesCollabLogTest extends WgwDatabaseTestCase
{
    use SendsCollabLog;
    use SendsFramedCollaboration;

    private const STATE = "\x00\x01\x02\xff";

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('bob', displayName: 'Bob');
        app(UserCalendarCollectionsProvisioner::class)->ensureForPrincipal('principals/bob');
    }

    public function test_phase_one_folds_and_refuses_appends(): void
    {
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');

        $this->append($id, "\x02a")->assertStatus(409)->assertJsonPath('code', 'epochs_disabled');
        $frame = self::readLogFrame((string) $this->load($id)->assertOk()->getContent());
        $this->assertSame('fold', $frame['header']['mode']);
        $this->assertSame(self::STATE, $frame['base']);

        $this->fold($id, "\x01folded", 0, 'Body, folded', 'Inside', '"'.sha1("Body\0Inside").'"')
            ->assertOk()
            ->assertJsonPath('textWritten', true);
        $this->readNote($id)->assertJsonPath('body', 'Body, folded');
        // An old client still reads and saves in phase 1.
        $this->withBearer($this->bob())->get('/api/v1/notes/items/'.$id.'?format=yjs')->assertOk();
    }

    public function test_the_load_names_the_text_its_state_was_written_from(): void
    {
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');
        $written = '"'.sha1("Body\0Inside").'"';

        // The same tag the legacy read sends (#2208), so the client checks the state against the text.
        $this->load($id)->assertOk()->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, $written);
        $this->withBearer($this->bob())->get('/api/v1/notes/items/'.$id.'?format=yjs')
            ->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, $written);

        // A fold without text moves the state, not the text it was written from.
        $this->fold($id, "\x01folded", 0, null, null, null)->assertOk();
        $this->load($id)->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, $written);
    }

    public function test_a_fold_with_text_names_its_own_text_on_the_next_load(): void
    {
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');

        $this->fold($id, "\x01again", 0, 'New body', 'Inside', '"'.sha1("Body\0Inside").'"')
            ->assertOk()
            ->assertJsonPath('textWritten', true);
        $this->load($id)->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, '"'.sha1("New body\0Inside").'"');
    }

    public function test_load_append_and_fold_with_the_setting_on(): void
    {
        config(['wgw.collab.epochs' => true]);
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');

        $this->append($id, "\x02a")->assertCreated()->assertJsonPath('seq', 1);
        $this->append($id, "\x02b")->assertCreated()->assertJsonPath('seq', 2);
        $frame = self::readLogFrame((string) $this->load($id)->assertOk()->getContent());
        $this->assertSame(["\x02a", "\x02b"], $frame['entries']);
        $this->assertSame('"'.sha1("Body\0Inside").'"', $frame['header']['contentTag']);

        $this->fold($id, "\x01folded", 1, null, null, null)->assertOk()->assertJsonPath('lastSeq', 2);
        $after = self::readLogFrame((string) $this->load($id)->getContent());
        $this->assertSame("\x01folded", $after['base']);
        $this->assertSame(["\x02b"], $after['entries']);

        // Phase 2: an old client is refused on a note with a log.
        $this->withBearer($this->bob())->get('/api/v1/notes/items/'.$id.'?format=yjs')
            ->assertStatus(409)
            ->assertJsonPath('code', 'client_outdated');
    }

    public function test_a_yjs_only_append_over_an_outside_edit_is_refused(): void
    {
        config(['wgw.collab.epochs' => true]);
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');
        $this->rewriteViaCalDav($id, ['body' => 'From outside']);

        $this->append($id, "\x02a")
            ->assertStatus(409)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('code', 'external_write');
        $this->load($id)->assertHeader(CollabExternalWrite::HEADER, '1');
        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
    }

    public function test_a_move_to_another_notebook_keeps_the_log(): void
    {
        config(['wgw.collab.epochs' => true]);
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');
        $this->append($id, "\x02a")->assertCreated();
        $dest = (string) $this->withBearer($this->bob())->postJson('/api/v1/notes/notebooks', ['name' => 'Elsewhere'])
            ->assertCreated()
            ->json('id');

        // A notebook move keeps the calendar object, so the document id and its log stay.
        $this->withBearer($this->bob())
            ->withHeader('If-Match', (string) $this->readNote($id)->json('etag'))
            ->patchJson('/api/v1/notes/items/'.$id, ['notebookId' => $dest])
            ->assertOk()
            ->assertJsonPath('notebookId', $dest);

        $frame = self::readLogFrame((string) $this->load($id)->assertOk()->getContent());
        $this->assertSame(self::STATE, $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);
    }

    public function test_deleting_the_note_drops_its_log(): void
    {
        config(['wgw.collab.epochs' => true]);
        $id = $this->noteSavedThroughTheApp('Inside', 'Body');
        $this->append($id, "\x02a")->assertCreated();

        $this->withBearer($this->bob())
            ->withHeader('If-Match', (string) $this->readNote($id)->json('etag'))
            ->deleteJson('/api/v1/notes/items/'.$id)
            ->assertSuccessful();

        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
        $this->assertSame(0, CollabEpoch::query()->count());
    }

    private function noteSavedThroughTheApp(string $title, string $body): string
    {
        $id = (string) $this->withBearer($this->bob())
            ->postJson('/api/v1/notes/items', [
                'notebookId' => CalendarCollectionUris::NOTE_GENERAL,
                'title' => $title,
                'body' => $body,
            ])
            ->assertCreated()
            ->json('id');
        $previous = $this->defaultHeaders;
        try {
            $this->withBearer($this->bob())
                ->putCollaboration('/api/v1/notes/items/'.$id, $body, self::STATE, ['If-None-Match' => '*'], $title)
                ->assertNoContent();
        } finally {
            $this->defaultHeaders = $previous;
        }

        return $id;
    }

    private function append(string $id, string $update): TestResponse
    {
        return $this->withBearer($this->bob())
            ->sendLog('POST', '/api/v1/notes/items/'.$id.'/updates', self::logFrame(['epoch' => 'e0'], $update));
    }

    private function fold(string $id, string $base, int $foldsThrough, ?string $body, ?string $title, ?string $textMatch): TestResponse
    {
        $header = ['epoch' => 'e0', 'foldsThrough' => $foldsThrough];
        if ($textMatch !== null) {
            $header['textMatch'] = $textMatch;
            $header['title'] = $title;
        }

        return $this->withBearer($this->bob())->sendLog(
            'PUT',
            '/api/v1/notes/items/'.$id,
            self::logFrame($header, $base, $body),
            ['If-Match' => '"'.sha1(self::STATE).'"'],
        );
    }

    private function load(string $id): TestResponse
    {
        return $this->withBearer($this->bob())->get('/api/v1/notes/items/'.$id.'?format=yjs_log');
    }

    private function readNote(string $id): TestResponse
    {
        return $this->withBearer($this->bob())->getJson('/api/v1/notes/items/'.$id)->assertOk();
    }

    private function bob(): string
    {
        return $this->issueBearerTokenFor('bob');
    }

    /**
     * @param  array<string, mixed>  $patch
     */
    private function rewriteViaCalDav(string $noteId, array $patch): void
    {
        $object = CalendarObject::query()->where('uid', $noteId)->where('componenttype', 'VJOURNAL')->firstOrFail();
        $instance = CalendarInstance::query()->where('calendarid', (int) $object->calendarid)->firstOrFail();
        $raw = is_string($object->calendardata) ? $object->calendardata : (string) $object->calendardata;
        app(WgwCalendarBackendFactory::class)->calBackend()->updateCalendarObject(
            [(int) $instance->calendarid, (int) $instance->id],
            (string) $object->uri,
            app(NoteJournalConverter::class)->mergeIntoIcs($raw, $patch),
        );
    }
}
