<?php

declare(strict_types=1);

namespace Tests\Feature\Contacts;

use App\Models\Addressbook;
use App\Models\Card;
use App\Services\AppleArchive\SqliteWal;
use App\Services\Contacts\AddressBookCollectionUris;
use App\Services\Contacts\AddressBookRepository;
use App\Services\Jmap\Blobs\JmapBlobService;
use Illuminate\Testing\TestResponse;
use Sabre\VObject\Reader;
use Tests\Support\AppleArchive\AbbuFixture;
use Tests\Support\ContactsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Apple Contacts archive import end to end: blob upload, unpack, steps through
 * the existing vCard import, re-import, ownership and the no-sqlite message.
 */
final class AppleArchiveImportApiTest extends WgwDatabaseTestCase
{
    use ContactsTestFixtures;

    private string $dir;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpContactsFixtures();
        $this->dir = sys_get_temp_dir().'/wgw-abbu-api-'.bin2hex(random_bytes(6));
        mkdir($this->dir, 0700, true);
    }

    protected function tearDown(): void
    {
        SqliteWal::pretendUnavailable(false);
        exec('rm -rf '.escapeshellarg($this->dir).' '.escapeshellarg(storage_path('app/apple-archive')));
        parent::tearDown();
    }

    /** Two sources: one with 3 contacts and a group, one empty. @return string the zip bytes */
    private function archive(int $contacts = 3): string
    {
        $f = new AbbuFixture($this->dir.'/s1/AddressBook-v22.abcddb');
        $pks = [];
        for ($i = 1; $i <= $contacts; $i++) {
            $pks[] = $f->contact(
                ['ZFIRSTNAME' => 'Person'.$i, 'ZLASTNAME' => 'Test', 'ZBIRTHDAY' => 0.0 + 86400 * 400, 'ZIMAGEDATA' => $i === 1 ? AbbuFixture::inlinePhoto(AbbuFixture::jpeg(32, 32)) : null],
                ['ZABCDEMAILADDRESS' => [['ZADDRESS' => "p$i@example.com", 'ZLABEL' => '_$!<Work>!$_']]],
            );
        }
        $f->group('Friends', array_slice($pks, 0, 2));
        $empty = new AbbuFixture($this->dir.'/s2/AddressBook-v22.abcddb');
        $files = $f->archiveFiles('Sources/FULL-0001/', $this->dir.'/c1') + $empty->archiveFiles('Sources/EMPTY-0001/', $this->dir.'/c2');
        $zip = AbbuFixture::zip($this->dir.'/a.zip', $files);

        return (string) file_get_contents($zip);
    }

    private function upload(string $user, string $bytes): string
    {
        return app(JmapBlobService::class)->store($user, 'application/zip', $bytes)['blobId'];
    }

    private function prepare(string $token, string $blobId): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/contacts/imports/apple-archive', ['blobId' => $blobId]);
    }

    /** @return array<string, mixed> the final step response */
    private function runAll(string $token, string $archiveId, string $source, string $book = 'default'): array
    {
        $cursor = null;
        for ($i = 0; $i < 50; $i++) {
            $r = $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$archiveId/steps", ['sourceId' => $source, 'addressBookId' => $book, 'cursor' => $cursor]);
            $r->assertOk();
            if ($r->json('done')) {
                return $r->json();
            }
            $cursor = $r->json('cursor');
        }
        $this->fail('The import did not finish.');
    }

    public function test_the_report_sends_empty_tallies_as_json_objects(): void
    {
        $token = $this->userBearerToken();
        $archiveId = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $raw = '';
        $cursor = null;
        for ($i = 0; $i < 50 && ! str_contains($raw, '"done":true'); $i++) {
            $r = $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$archiveId/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => 'default', 'cursor' => $cursor])->assertOk();
            $raw = (string) $r->getContent();
            $cursor = $r->json('cursor');
        }

        // Tallies keyed by reason: an empty one is {} so a client can read it as a map.
        foreach (['cardsFailed', 'unconvertedFields', 'importFailed'] as $tally) {
            $this->assertStringContainsString('"'.$tally.'":{', $raw, $tally);
        }
    }

    public function test_prepare_lists_only_non_empty_sources_with_counts(): void
    {
        $r = $this->prepare($this->userBearerToken(), $this->upload('bob', $this->archive()));

        $r->assertCreated()->assertJsonCount(1, 'sources')
            ->assertJsonPath('sources.0.id', 'FULL-0001')
            ->assertJsonPath('sources.0.contacts', 3)
            ->assertJsonPath('sources.0.groups', 1);
        $this->assertMatchesRegularExpression('/^[a-f0-9]{32}$/', $r->json('archiveId'));
    }

    public function test_steps_import_contacts_then_the_group_and_the_report_adds_up(): void
    {
        $token = $this->userBearerToken();
        $archiveId = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $final = $this->runAll($token, $archiveId, 'FULL-0001');
        $report = $final['report'];

        $this->assertTrue($report['balanced']);
        $this->assertSame(3, $report['contactsInFile']);
        $this->assertSame(3, $report['contactsConverted']);
        $this->assertSame(1, $report['groupsConverted']);
        $this->assertSame(4, $report['cardsSent']);
        $this->assertSame(4, $report['imported']);
        $this->assertSame(0, $report['alreadyThere']);
        $this->assertSame([], $report['importFailed']);
        $this->assertSame(1, $report['photosEmbedded']);

        $uris = Card::query()->pluck('carddata')->all();
        $this->assertCount(4, $uris);
        $group = array_values(array_filter($uris, static fn (string $d): bool => str_contains($d, 'KIND:group')));
        $this->assertCount(1, $group);
        $this->assertSame(2, substr_count((string) $group[0], 'MEMBER'), 'The group card holds both members.');
        foreach ($uris as $data) {
            $this->assertSame([], Reader::read($data)->validate());
        }
    }

    public function test_golden_converted_cards_survive_the_existing_import_with_their_main_fields(): void
    {
        $token = $this->userBearerToken();
        $archiveId = $this->prepare($token, $this->upload('bob', $this->archive(1)))->json('archiveId');
        $this->runAll($token, $archiveId, 'FULL-0001');
        $card = (string) Card::query()->where('carddata', 'like', '%Person1%')->value('carddata');
        $vcard = Reader::read($card);

        $this->assertSame('Person1 Test', (string) $vcard->FN);
        $this->assertSame('p1@example.com', (string) $vcard->EMAIL);
        $this->assertNotNull($vcard->PHOTO, 'The photo is kept by the existing import.');
        $this->assertNotNull($vcard->BDAY);
    }

    public function test_importing_again_counts_everything_as_already_there(): void
    {
        $token = $this->userBearerToken();
        $blob = $this->upload('bob', $this->archive());
        $this->runAll($token, $this->prepare($token, $blob)->json('archiveId'), 'FULL-0001');
        $second = $this->runAll($token, $this->prepare($token, $blob)->json('archiveId'), 'FULL-0001')['report'];

        $this->assertSame(0, $second['imported']);
        $this->assertSame(4, $second['alreadyThere']);
        $this->assertTrue($second['balanced']);
        $this->assertSame(4, Card::query()->count());
    }

    public function test_a_long_import_runs_in_several_steps_and_resumes_from_the_server_cursor(): void
    {
        config(['wgw.jmap.step_max_seconds' => 0.000001]);
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive(130)))->json('archiveId');
        $url = "/api/v1/contacts/imports/apple-archive/$id/steps";
        $cursor = null;
        $steps = 0;
        do {
            $r = $this->withBearer($token)->postJson($url, ['sourceId' => 'FULL-0001', 'addressBookId' => 'default', 'cursor' => $cursor])->assertOk();
            $cursor = $r->json('cursor');
            $steps++;
        } while (! $r->json('done') && $steps < 20);

        $this->assertGreaterThan(2, $steps, 'A tiny step budget must split the work.');
        $this->assertTrue($r->json('report.balanced'));
        $this->assertSame(131, $r->json('report.imported'));
        $this->assertSame(131, Card::query()->count());
    }

    public function test_a_repeated_cursor_returns_the_stored_answer_and_does_not_count_twice(): void
    {
        config(['wgw.jmap.step_max_seconds' => 0.000001]);
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive(130)))->json('archiveId');
        $url = "/api/v1/contacts/imports/apple-archive/$id/steps";
        $body = ['sourceId' => 'FULL-0001', 'addressBookId' => 'default'];
        $first = $this->withBearer($token)->postJson($url, $body)->json();
        $again = $this->withBearer($token)->postJson($url, $body)->json();

        $this->assertSame($first, $again);
        $this->withBearer($token)->postJson($url, $body + ['cursor' => 'c:999'])->assertStatus(409)->assertJsonPath('code', 'cursor_mismatch');
    }

    public function test_another_users_archive_is_not_found(): void
    {
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $carol = $this->carolBearerToken();

        $this->withBearer($carol)->postJson("/api/v1/contacts/imports/apple-archive/$id/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => 'default'])->assertNotFound();
        $this->withBearer($carol)->deleteJson("/api/v1/contacts/imports/apple-archive/$id")->assertNotFound();
        $this->withBearer($token)->deleteJson("/api/v1/contacts/imports/apple-archive/$id")->assertNoContent();
        $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$id/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => 'default'])->assertNotFound();
    }

    public function test_a_blob_of_another_user_is_unknown(): void
    {
        $blob = $this->upload('carol', $this->archive());

        $this->prepare($this->userBearerToken(), $blob)->assertStatus(400);
    }

    public function test_another_users_address_book_is_refused_and_nothing_is_written(): void
    {
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $before = Card::query()->count();
        $r = $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$id/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => 'no-such-book']);

        $this->assertContains($r->status(), [403, 404]);
        $this->assertSame($before, Card::query()->count());
    }

    public function test_a_read_only_address_book_is_refused(): void
    {
        $this->seedSharedTeamForEveryone();
        app(AddressBookRepository::class)->update('carol', 'default', [
            'shareWith' => ['bob' => ['mayRead' => true, 'mayWrite' => false]],
        ]);
        $carolsBook = (int) Addressbook::query()
            ->where('principaluri', 'principals/carol')
            ->where('uri', AddressBookCollectionUris::CALDAV_URI)
            ->firstOrFail()
            ->id;
        $sharedId = AddressBookCollectionUris::sharedApiId($carolsBook);
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $before = Card::query()->count();

        $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$id/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => $sharedId])->assertForbidden();
        $this->assertSame($before, Card::query()->count());
    }

    public function test_a_second_prepare_replaces_the_first_job_so_scratch_use_stays_bounded(): void
    {
        $token = $this->userBearerToken();
        $blob = $this->upload('bob', $this->archive());
        $first = $this->prepare($token, $blob)->assertCreated()->json('archiveId');
        $second = $this->prepare($token, $blob)->assertCreated()->json('archiveId');

        $jobs = array_map('basename', glob(storage_path('app/apple-archive').'/*/*', GLOB_ONLYDIR) ?: []);
        $this->assertSame([$second], $jobs);
        $this->withBearer($token)->postJson("/api/v1/contacts/imports/apple-archive/$first/steps", ['sourceId' => 'FULL-0001', 'addressBookId' => 'default'])->assertNotFound();
    }

    public function test_unknown_source_and_bad_cursor_shape(): void
    {
        $token = $this->userBearerToken();
        $id = $this->prepare($token, $this->upload('bob', $this->archive()))->json('archiveId');
        $url = "/api/v1/contacts/imports/apple-archive/$id/steps";

        $this->withBearer($token)->postJson($url, ['sourceId' => 'NOPE', 'addressBookId' => 'default'])->assertNotFound();
        $this->withBearer($token)->postJson($url, ['sourceId' => 'FULL-0001', 'addressBookId' => 'default', 'cursor' => '../x'])->assertStatus(400);
    }

    public function test_not_a_zip_and_a_zip_without_an_address_book_are_clear_422s(): void
    {
        $token = $this->userBearerToken();
        $this->prepare($token, $this->upload('bob', 'plain text'))->assertStatus(422)->assertJsonPath('code', 'not_apple_archive');

        $zip = AbbuFixture::zip($this->dir.'/other.zip', ['notes.txt' => 'bytes:hi']);
        $this->prepare($token, $this->upload('bob', (string) file_get_contents($zip)))->assertStatus(422)->assertJsonPath('code', 'not_apple_archive');
    }

    public function test_an_archive_without_any_contacts_is_an_error_and_leaves_no_job(): void
    {
        $jobs = glob(storage_path('app/apple-archive').'/*/*') ?: [];
        $empty = new AbbuFixture($this->dir.'/e/AddressBook-v22.abcddb');
        $zip = AbbuFixture::zip($this->dir.'/e.zip', $empty->archiveFiles('Sources/E-1/', $this->dir.'/ec'));

        $this->prepare($this->userBearerToken(), $this->upload('bob', (string) file_get_contents($zip)))
            ->assertStatus(422)->assertJsonPath('code', 'empty_archive');
        $this->assertSame($jobs, glob(storage_path('app/apple-archive').'/*/*') ?: []);
    }

    public function test_missing_pdo_sqlite_names_the_vcard_export_fallback(): void
    {
        SqliteWal::pretendUnavailable(true);

        $r = $this->prepare($this->userBearerToken(), $this->upload('bob', $this->archive()));

        $r->assertStatus(422)->assertJsonPath('code', 'sqlite_unavailable');
        $this->assertStringContainsString('Export vCard', (string) $r->json('detail'));
    }
}
