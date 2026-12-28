<?php

declare(strict_types=1);

namespace Tests\Feature\Tasks;

use App\Models\CalendarObject;
use App\Models\CollabEpoch;
use App\Models\CollabEpochArchive;
use App\Models\CollabUpdateLogEntry;
use App\Services\Collab\CollabExternalWrite;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabUpdateLog;
use Illuminate\Testing\TestResponse;
use Tests\Support\SendsCollabLog;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2446 chunk A: the collab log of a task's title and description. The log is
 * keyed by calendar object and VTODO uid, so two tasks in one file keep their own.
 */
final class TaskTextCollabLogTest extends WgwDatabaseTestCase
{
    use SendsCollabLog;
    use SendsFramedCollaboration;
    use TasksTestFixtures;

    private const STATE = "\x00\x01\x02\xff";

    private const UID = 'urn:uuid:5b2f2a10-1f61-4f5c-9a0c-2b1a4d1c9e01';

    private string $taskId;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        config(['wgw.collab.epochs' => true]);
        $this->taskId = $this->seedTaskViaPdo('bob', 'log.ics', $this->todo('Plan', 'First notes', self::UID));
    }

    public function test_load_append_and_fold_with_text(): void
    {
        $this->firstSave('Plan', 'Typed')->assertNoContent();

        $this->append("\x02a")->assertCreated()->assertJsonPath('seq', 1);
        $this->append("\x02b")->assertCreated()->assertJsonPath('seq', 2);

        $load = $this->load()->assertOk();
        $frame = self::readLogFrame((string) $load->getContent());
        $this->assertSame(self::STATE, $frame['base']);
        $this->assertSame(["\x02a", "\x02b"], $frame['entries']);
        $this->assertSame('append', $frame['header']['mode']);
        $contentTag = '"'.sha1("Typed\0Plan").'"';
        $this->assertSame($contentTag, $frame['header']['contentTag']);
        // The text the state was written from, as the legacy read names it (#2208).
        $load->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, $contentTag);
        $this->load(['If-None-Match' => (string) $load->headers->get('ETag')])->assertStatus(304);

        $this->withBearer($this->bob())
            ->sendLog('PUT', $this->textUrl(), self::logFrame(
                ['epoch' => 'e0', 'foldsThrough' => 2, 'textMatch' => $contentTag, 'title' => 'Plan, renamed'],
                "\x01folded",
                'Typed together',
            ), ['If-Match' => '"'.sha1(self::STATE).'"'])
            ->assertOk()
            ->assertJsonPath('lastSeq', 2)
            ->assertJsonPath('textWritten', true)
            ->assertJsonPath('baseEtag', '"'.sha1("\x01folded").'"');

        $this->readText()->assertJsonPath('title', 'Plan, renamed')->assertJsonPath('description', 'Typed together');
        $after = self::readLogFrame((string) $this->load()->getContent());
        $this->assertSame("\x01folded", $after['base']);
        $this->assertSame([], $after['entries']);
        $this->load()->assertHeaderMissing(CollabExternalWrite::HEADER);
        $this->load()->assertHeader(CollabExternalWrite::CONTENT_TAG_HEADER, '"'.sha1("Typed together\0Plan, renamed").'"');
    }

    public function test_an_append_before_the_first_state_holds_its_text_for_the_first_fold(): void
    {
        $contentTag = '"'.sha1("First notes\0Plan").'"';

        $this->withBearer($this->bob())
            ->sendLog('POST', $this->textUrl().'/updates', self::logFrame(['epoch' => 'e0', 'textMatch' => $contentTag], "\x02a", 'Typed'))
            ->assertCreated()
            ->assertJsonPath('textWritten', false);

        $this->readText()->assertJsonPath('description', 'First notes');
        $frame = self::readLogFrame((string) $this->load()->getContent());
        $this->assertSame('', $frame['base']);
        $this->assertSame(["\x02a"], $frame['entries']);

        // The first fold still names the text it started from.
        $fold = self::logFrame(['epoch' => 'e0', 'foldsThrough' => 1, 'textMatch' => $contentTag, 'title' => 'Plan'], "\x01first", 'Typed');
        $this->withBearer($this->bob())->sendLog('PUT', $this->textUrl(), $fold, ['If-None-Match' => '*'])
            ->assertStatus(428);
        $seen = (string) $this->readText()->headers->get('ETag');
        $this->withBearer($this->bob())->sendLog('PUT', $this->textUrl(), $fold, ['If-None-Match' => '*', CollabExternalWrite::HEADER => $seen])
            ->assertOk()
            ->assertJsonPath('textWritten', true);
        $this->readText()->assertJsonPath('description', 'Typed');
    }

    public function test_old_clients_are_refused_once_the_task_has_a_log(): void
    {
        $this->firstSave('Plan', 'Typed')->assertNoContent();
        $this->append("\x02a")->assertCreated();

        $this->withBearer($this->bob())->get($this->textUrl().'?format=yjs')
            ->assertStatus(409)
            ->assertJsonPath('code', 'client_outdated');
        $this->withBearer($this->bob())
            ->putCollaboration($this->textUrl(), 'Old', self::STATE, ['If-Match' => '"'.sha1(self::STATE).'"'], 'Plan')
            ->assertStatus(409)
            ->assertJsonPath('code', 'client_outdated');
    }

    public function test_two_tasks_in_one_calendar_file_keep_their_own_logs(): void
    {
        $this->taskId = $this->seedTaskViaPdo('bob', 'multi.ics', $this->todo('First', 'One', 'multi-first'));
        $current = (string) CalendarObject::query()->where('uri', 'multi.ics')->firstOrFail()->calendardata;
        $second = "BEGIN:VTODO\r\nUID:multi-second\r\nDTSTAMP:20261118T000000Z\r\nSUMMARY:Second\r\nEND:VTODO\r\n";
        $this->updateTaskViaPdo('bob', 'multi.ics', str_replace("END:VCALENDAR\r\n", $second."END:VCALENDAR\r\n", $current));

        $this->taskId = 'multi#multi-first';
        $this->firstSave('First', 'Typed')->assertNoContent();
        $this->append("\x02first")->assertCreated();
        $this->taskId = 'multi#multi-second';
        $this->firstSave('Second', 'Also typed')->assertNoContent();
        $this->append("\x02second-a")->assertCreated()->assertJsonPath('seq', 1);
        $this->append("\x02second-b")->assertCreated()->assertJsonPath('seq', 2);

        $this->assertSame(["\x02second-a", "\x02second-b"], self::readLogFrame((string) $this->load()->getContent())['entries']);
        $this->taskId = 'multi#multi-first';
        $this->assertSame(["\x02first"], self::readLogFrame((string) $this->load()->getContent())['entries']);
        $this->assertSame(2, CollabEpoch::query()->count());

        // Deleting one task drops its log and leaves the other's.
        $this->taskId = 'multi#multi-second';
        $this->withBearer($this->bob())
            ->withHeader('If-Match', (string) $this->showTask()->json('etag'))
            ->deleteJson($this->taskUrl())
            ->assertNoContent();
        $this->assertSame(1, CollabUpdateLogEntry::query()->count());
        $this->taskId = 'multi#multi-first';
        $this->assertSame(["\x02first"], self::readLogFrame((string) $this->load()->getContent())['entries']);
    }

    public function test_deleting_the_task_drops_its_log(): void
    {
        $this->firstSave('Plan', 'Typed')->assertNoContent();
        $this->append("\x02a")->assertCreated();

        $this->withBearer($this->bob())
            ->withHeader('If-Match', (string) $this->showTask()->json('etag'))
            ->deleteJson($this->taskUrl())
            ->assertNoContent();

        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
        $this->assertSame(0, CollabEpoch::query()->count());
    }

    public function test_a_move_to_another_list_drops_the_log_with_the_state(): void
    {
        $this->firstSave('Plan', 'Typed')->assertNoContent();
        $this->append("\x02wiped in list A")->assertCreated();
        $sourceId = (int) CalendarObject::query()->where('uri', 'log.ics')->value('id');
        $documentId = CollabLogIds::task($sourceId, self::UID);
        app(CollabUpdateLog::class)->compact($documentId, 'e0', 'e0000000000000001', 1, self::STATE, sha1('next'), 0, $sourceId);
        $this->assertSame(1, CollabEpochArchive::query()->count());
        $workId = (string) $this->withBearer($this->bob())
            ->postJson('/api/v1/tasks/tasklists', ['name' => 'Work'])
            ->assertCreated()
            ->json('id');

        // A move makes a new calendar object, so the document id changes. The state
        // does not move (#2208), and its log and archives go with it.
        $this->withBearer($this->bob())
            ->withHeader('If-Match', (string) $this->showTask()->json('etag'))
            ->putJson($this->taskUrl(), ['taskListIds' => [$workId => true], 'title' => 'Plan', 'description' => 'Typed'])
            ->assertOk()
            ->assertJsonPath('taskListId', $workId);
        $this->flushHeaders();

        $this->assertSame(0, CollabUpdateLogEntry::query()->count());
        $this->assertSame(0, CollabEpoch::query()->count());
        $this->assertSame(0, CollabEpochArchive::query()->count());
        $frame = self::readLogFrame((string) $this->load()->assertOk()->getContent());
        $this->assertSame('', $frame['base']);
        $this->assertSame([], $frame['entries']);
        $this->assertSame('Typed', $this->readText()->json('description'));
    }

    public function test_a_yjs_only_append_over_a_native_edit_is_refused(): void
    {
        $this->firstSave('Plan', 'Typed')->assertNoContent();
        $this->updateTaskViaPdo('bob', 'log.ics', $this->todo('Plan', 'From Reminders', self::UID));

        $this->append("\x02a")
            ->assertStatus(409)
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('code', 'external_write');
        $this->load()->assertHeader(CollabExternalWrite::HEADER, '1');
        $this->assertSame(0, CollabUpdateLogEntry::query()->count());

        // Acknowledged, a yjs-only append lands and the task stays flagged.
        $seen = (string) $this->readText()->headers->get('ETag');
        $this->append("\x02restore", [CollabExternalWrite::HEADER => $seen])->assertCreated();
        $this->load()->assertHeader(CollabExternalWrite::HEADER, '1');
        $this->assertSame('From Reminders', $this->readText()->json('description'));
    }

    private function todo(string $summary, string $description, string $uid): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//Reminders//EN\r\nBEGIN:VTODO\r\nUID:{$uid}\r\n"
            ."DTSTAMP:20261118T000000Z\r\nSUMMARY:{$summary}\r\nDESCRIPTION:{$description}\r\nSTATUS:NEEDS-ACTION\r\n"
            ."END:VTODO\r\nEND:VCALENDAR\r\n";
    }

    /** An old-client first save creates the state before the log exists. */
    private function firstSave(string $title, string $description): TestResponse
    {
        $seen = (string) $this->readText()->headers->get('ETag');
        $previous = $this->defaultHeaders;
        try {
            return $this->withBearer($this->bob())->putCollaboration($this->textUrl(), $description, self::STATE, [
                'If-None-Match' => '*',
                CollabExternalWrite::HEADER => $seen,
            ], $title);
        } finally {
            $this->defaultHeaders = $previous;
        }
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function append(string $update, array $headers = []): TestResponse
    {
        return $this->withBearer($this->bob())
            ->sendLog('POST', $this->textUrl().'/updates', self::logFrame(['epoch' => 'e0'], $update), $headers);
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function load(array $headers = []): TestResponse
    {
        return $this->withBearer($this->bob())->withHeaders($headers)->get($this->textUrl().'?format=yjs_log');
    }

    private function readText(): TestResponse
    {
        return $this->withBearer($this->bob())->getJson($this->textUrl());
    }

    private function showTask(): TestResponse
    {
        return $this->withBearer($this->bob())->getJson($this->taskUrl())->assertOk();
    }

    private function bob(): string
    {
        return $this->issueBearerTokenFor('bob');
    }

    private function taskUrl(): string
    {
        return '/api/v1/tasks/items/'.rawurlencode($this->taskId);
    }

    private function textUrl(): string
    {
        return $this->taskUrl().'/text';
    }
}
