<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Services\Jmap\Blobs\BlobContent;
use App\Services\Jmap\Blobs\FreeSpaceSource;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\MailAttachmentCopyToDriveMethod;
use App\Services\Mail\Jmap\MailBlobResolver;
use Illuminate\Contracts\Filesystem\Filesystem;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** An attachment saved in Drive on the server (#401): scope, default folder, names, quota. */
final class MailAttachmentToDriveTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    private const PDF = "%PDF-1.4\nreport\n%%EOF\n";

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->app->instance(MailBlobResolver::class, new class extends MailBlobResolver
        {
            public function __construct() {}

            public function resolve(MailAccount $account, string $blobId): ?BlobContent
            {
                return $blobId === 'mb-e1-2' ? BlobContent::fromString("%PDF-1.4\nreport\n%%EOF\n", 'application/pdf') : null;
            }
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_without_a_folder_it_lands_in_mail_attachments_made_on_first_use(): void
    {
        $account = $this->account('mail-bobpersona', MailAccount::OWNER_USER, 'bob');

        $first = $this->copy('bob', $account, ['name' => 'report.pdf']);
        $second = $this->copy('bob', $account, ['name' => 'report.pdf']);

        $folder = app(FileNodeIndexService::class)->liveByKey('users/bob/Mail attachments');
        $this->assertNotNull($folder);
        $this->assertSame($folder->node_id, $first['parentId']);
        $this->assertSame($folder->node_id, $second['parentId']);
        $this->assertSame('report.pdf', $first['name']);
        // The same name again: Drive's collision rule, not an overwrite.
        $this->assertNotSame('report.pdf', $second['name']);
        $this->assertStringStartsWith('report', $second['name']);
        $this->assertNotSame($first['fileNodeId'], $second['fileNodeId']);
        $file = app(FileNodeIndexService::class)->liveByKey('users/bob/Mail attachments/report.pdf');
        $this->assertSame(strlen(self::PDF), (int) $file?->size_bytes);
    }

    public function test_a_team_mailbox_saves_only_into_that_teams_drive(): void
    {
        $team = $this->account('mail-teammailbx', MailAccount::OWNER_TEAM, 'team');

        $saved = $this->copy('bob', $team, ['name' => 'invoice.pdf']);
        $this->assertNotNull(app(FileNodeIndexService::class)->liveByKey('groups/team/Mail attachments/invoice.pdf'));

        // Bob's own Drive is not the Team's: refused, nothing written there.
        $own = $this->folder('bob', 'users/bob');
        $this->assertJmapError('forbidden', fn () => $this->copy('bob', $team, ['name' => 'invoice.pdf', 'parentId' => $own]));
        $this->assertNull(app(FileNodeIndexService::class)->liveByKey('users/bob/invoice.pdf'));
        // And a personal mailbox does not save into the Team's Drive.
        $mine = $this->account('mail-bobpersona', MailAccount::OWNER_USER, 'bob');
        $this->assertJmapError('forbidden', fn () => $this->copy('bob', $mine, ['name' => 'x.pdf', 'parentId' => $saved['parentId']]));
    }

    public function test_someone_else_s_mailbox_folder_or_part_is_refused(): void
    {
        $bobs = $this->account('mail-bobpersona', MailAccount::OWNER_USER, 'bob');
        $this->assertJmapError('accountNotFound', fn () => $this->copy('carol', $bobs, ['name' => 'r.pdf']));
        $this->assertJmapError('invalidArguments', fn () => $this->copy('bob', $bobs, ['name' => 'r.pdf', 'blobId' => 'mb-e9-1']));
        $this->assertJmapError('invalidArguments', fn () => $this->copy('bob', $bobs, ['name' => 'r.pdf', 'parentId' => 'no-such-node']));
        $this->assertJmapError('invalidArguments', fn () => $this->copy('bob', $bobs, ['name' => ' ']));
    }

    public function test_a_full_drive_refuses_the_copy(): void
    {
        $account = $this->account('mail-bobpersona', MailAccount::OWNER_USER, 'bob');
        $this->app->instance(FreeSpaceSource::class, new class implements FreeSpaceSource
        {
            public function freeBytes(Filesystem $disk): ?int
            {
                return 0;
            }
        });
        $this->assertJmapError('overQuota', fn () => $this->copy('bob', $account, ['name' => 'report.pdf']));
    }

    public function test_the_method_is_served_over_jmap(): void
    {
        $account = $this->account('mail-bobpersona', MailAccount::OWNER_USER, 'bob');
        $token = $this->issueBearerTokenFor('bob');

        $response = $this->withHeader('Authorization', 'Bearer '.$token)->postJson('/api/v1/jmap', [
            'using' => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
            'methodCalls' => [['MailAttachment/copyToDrive', ['accountId' => $account->jmap_id, 'blobId' => 'mb-e1-2', 'name' => 'report.pdf', 'parentId' => null], 'c']],
        ]);
        $this->assertSame(200, $response->status(), (string) $response->getContent());
        $response = $response->json();

        $this->assertSame('MailAttachment/copyToDrive', $response['methodResponses'][0][0]);
        $this->assertSame('report.pdf', $response['methodResponses'][0][1]['name']);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function copy(string $username, MailAccount $account, array $args): array
    {
        return app(MailAttachmentCopyToDriveMethod::class)->handle($username, $args + [
            'accountId' => $account->jmap_id,
            'blobId' => 'mb-e1-2',
            'parentId' => null,
        ]);
    }

    private function folder(string $username, string $key): string
    {
        app(FileNodeAccountSupport::class)->ensureAccountIndexed($username);

        return (string) app(FileNodeIndexService::class)->liveByKey($key)?->node_id;
    }

    private function assertJmapError(string $type, \Closure $call): void
    {
        try {
            $call();
            $this->fail('Expected the JMAP error '.$type);
        } catch (JmapMethodException $e) {
            $this->assertSame($type, $e->errorArgs()['type']);
        }
    }

    private function account(string $jmapId, string $ownerType, string $ownerId): MailAccount
    {
        return MailAccount::query()->firstOrCreate(['jmap_id' => $jmapId], [
            'owner_type' => $ownerType, 'owner_id' => $ownerId,
            'display_name' => $ownerId, 'email' => $ownerId.'@example.test',
            'imap_host' => 'imap.example.test', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => $ownerId,
            'imap_password_enc' => 'sealed', 'smtp_host' => 'smtp.example.test', 'smtp_port' => 465, 'smtp_security' => 'ssl',
            'created_at' => time(), 'updated_at' => time(),
        ]);
    }
}
