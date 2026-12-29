<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Services\Jmap\Blobs\BlobContent;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\Methods\MailAttachmentCopyToDriveMethod;
use App\Services\Mail\Jmap\MailBlobResolver;
use App\Services\Teams\TeamRoles;
use App\Storage\WgwStorage;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\DriveTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * `PUT /api/v1/mail/account/drive-folder` and the Team one (#401): the Drive folder a mailbox
 * saves attachments into, only inside that mailbox's own Drive; null and a folder that is gone
 * mean "Mail attachments".
 *
 * bob and alice are in the Team `team`; bob is its Team admin, alice is not. carol is in no Team.
 */
final class MailAccountDriveFolderTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        app(TeamRoles::class)->appoint('team', 'bob');
        $this->app->instance(MailBlobResolver::class, new class extends MailBlobResolver
        {
            public function __construct() {}

            public function resolve(MailAccount $account, string $blobId): ?BlobContent
            {
                return $blobId === 'mb-e1-2' ? BlobContent::fromString("%PDF-1.4\n%%EOF\n", 'application/pdf') : null;
            }
        });
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_a_chosen_folder_is_shown_and_attachments_save_into_it(): void
    {
        $account = $this->account(MailAccount::OWNER_USER, 'bob');
        $this->createDriveDirectory('/users/bob', 'Projects');
        $this->createDriveDirectory('/users/bob/Projects', 'Receipts');
        $receipts = $this->folder('bob', 'users/bob/Projects/Receipts');

        $response = $this->choose('bob', '/mail/account/drive-folder', $receipts);
        $response->assertOk();
        $this->assertSame(['id' => $receipts, 'path' => 'Projects / Receipts'], $response->json('account.driveFolder'));
        $this->assertSame(['id' => $receipts, 'path' => 'Projects / Receipts'], $this->show('bob', '/mail/account')->json('account.driveFolder'));

        $saved = $this->copy('bob', $account);
        $this->assertSame($receipts, $saved['parentId']);
        $this->assertNotNull(app(FileNodeIndexService::class)->liveByKey('users/bob/Projects/Receipts/report.pdf'));
        // A folder given with the save still wins.
        $top = $this->folder('bob', 'users/bob');
        $this->assertSame($top, $this->copy('bob', $account, $top)['parentId']);
    }

    public function test_null_and_a_folder_that_is_gone_mean_mail_attachments(): void
    {
        $account = $this->account(MailAccount::OWNER_USER, 'bob');
        $this->assertNull($this->show('bob', '/mail/account')->json('account.driveFolder'));
        $this->createDriveDirectory('/users/bob', 'Receipts');
        $receipts = $this->folder('bob', 'users/bob/Receipts');
        $this->choose('bob', '/mail/account/drive-folder', $receipts)->assertOk();

        $this->choose('bob', '/mail/account/drive-folder', null)->assertOk()->assertJsonPath('account.driveFolder', null);
        $this->assertNull($account->refresh()->drive_folder_id);

        // A choice whose folder no longer exists is not used: back to the default.
        $account->drive_folder_id = 'gone-node';
        $account->save();
        $this->assertNull($this->show('bob', '/mail/account')->json('account.driveFolder'));
        $saved = $this->copy('bob', $account);
        $this->assertSame($this->folder('bob', 'users/bob/Mail attachments'), $saved['parentId']);
    }

    public function test_a_chosen_folder_that_is_trashed_falls_back_and_a_trashed_folder_cannot_be_chosen(): void
    {
        $account = $this->account(MailAccount::OWNER_USER, 'bob');
        $this->createDriveDirectory('/users/bob', 'Receipts');
        $this->createDriveDirectory('/users/bob', 'Old');
        $receipts = $this->folder('bob', 'users/bob/Receipts');
        $old = $this->folder('bob', 'users/bob/Old');
        $this->choose('bob', '/mail/account/drive-folder', $receipts)->assertOk();

        // Drive's Delete moves the folder into .Trash and keeps its node id.
        $files = app(WgwStorage::class)->files();
        $files->makeDirectory('users/bob/.Trash');
        foreach (['Receipts', 'Old'] as $name) {
            $files->move('users/bob/'.$name, 'users/bob/.Trash/'.$name);
            app(FileNodeIndexService::class)->recordMove('users/bob/'.$name, 'users/bob/.Trash/'.$name);
        }

        $this->assertNull($this->show('bob', '/mail/account')->json('account.driveFolder'));
        $saved = $this->copy('bob', $account);
        $this->assertSame($this->folder('bob', 'users/bob/Mail attachments'), $saved['parentId']);

        $account->refresh()->update(['drive_folder_id' => null]);
        $this->choose('bob', '/mail/account/drive-folder', $old)->assertStatus(400);
        $this->assertNull($account->refresh()->drive_folder_id);
    }

    public function test_only_a_folder_of_the_mailboxs_own_drive_can_be_chosen(): void
    {
        $account = $this->account(MailAccount::OWNER_USER, 'bob');
        $this->createDriveDirectory('/groups/team', 'Shared');
        $teamFolder = $this->folder('bob', 'groups/team/Shared');
        $this->createDriveDirectory('/users/carol', 'Private');
        $carols = $this->folder('carol', 'users/carol/Private');
        $this->createDriveFile($this->issueBearerTokenFor('bob'), '/users/bob', 'notes.txt');
        $file = $this->folder('bob', 'users/bob/notes.txt');

        // The Team's Drive is not this mailbox's: refused, nothing stored.
        $this->choose('bob', '/mail/account/drive-folder', $teamFolder)->assertStatus(403);
        // Someone else's folder, a file and an unknown id are not folders bob sees.
        $this->choose('bob', '/mail/account/drive-folder', $carols)->assertStatus(400);
        $this->choose('bob', '/mail/account/drive-folder', $file)->assertStatus(400);
        $this->choose('bob', '/mail/account/drive-folder', 'no-such-node')->assertStatus(400);
        $this->assertNull($account->refresh()->drive_folder_id);
        // A body without folderId, or the wrong type.
        $this->signedIn('bob')->putJson('/api/v1/mail/account/drive-folder', [])->assertStatus(400);
        $this->signedIn('bob')->putJson('/api/v1/mail/account/drive-folder', ['folderId' => 7])->assertStatus(400);
        // No mailbox connected: nothing to choose for.
        $this->choose('carol', '/mail/account/drive-folder', $carols)->assertStatus(404);
    }

    public function test_a_team_mailbox_takes_a_team_folder_from_a_team_admin_only(): void
    {
        $team = $this->account(MailAccount::OWNER_TEAM, 'team');
        $this->createDriveDirectory('/groups/team', 'Invoices');
        $invoices = $this->folder('bob', 'groups/team/Invoices');
        $bobs = $this->folder('bob', 'users/bob');

        // alice is a member, not a Team admin: the same 404 as an unknown Team.
        $this->choose('alice', '/teams/team/mail/account/drive-folder', $invoices)->assertStatus(404);
        // bob's own Drive is not the Team's.
        $this->choose('bob', '/teams/team/mail/account/drive-folder', $bobs)->assertStatus(403);

        $this->choose('bob', '/teams/team/mail/account/drive-folder', $invoices)
            ->assertOk()
            ->assertJsonPath('account.driveFolder', ['id' => $invoices, 'path' => 'Invoices']);
        // Any member saving from the Team mailbox lands there.
        $this->assertSame($invoices, $this->copy('alice', $team)['parentId']);
    }

    private function signedIn(string $username): static
    {
        return $this->withHeader('Authorization', 'Bearer '.$this->issueBearerTokenFor($username));
    }

    /** @return TestResponse<Response> */
    private function choose(string $username, string $path, ?string $folderId): TestResponse
    {
        return $this->signedIn($username)->putJson('/api/v1'.$path, ['folderId' => $folderId]);
    }

    /** @return TestResponse<Response> */
    private function show(string $username, string $path): TestResponse
    {
        return $this->signedIn($username)->getJson('/api/v1'.$path)->assertOk();
    }

    /** @return array<string, mixed> */
    private function copy(string $username, MailAccount $account, ?string $parentId = null): array
    {
        return app(MailAttachmentCopyToDriveMethod::class)->handle($username, [
            'accountId' => $account->jmap_id,
            'blobId' => 'mb-e1-2',
            'name' => 'report.pdf',
            'parentId' => $parentId,
        ]);
    }

    private function folder(string $username, string $key): string
    {
        app(FileNodeAccountSupport::class)->ensureAccountIndexed($username);

        return (string) app(FileNodeIndexService::class)->liveByKey($key)?->node_id;
    }

    private function account(string $ownerType, string $ownerId): MailAccount
    {
        $jmapId = $ownerType === MailAccount::OWNER_TEAM ? 'mail-teammailbx' : 'mail-'.substr($ownerId.'persona', 0, 10);

        return MailAccount::query()->firstOrCreate(['jmap_id' => $jmapId], [
            'owner_type' => $ownerType, 'owner_id' => $ownerId,
            'display_name' => $ownerId, 'email' => $ownerId.'@example.test',
            'imap_host' => 'imap.example.test', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => $ownerId,
            'imap_password_enc' => 'sealed', 'smtp_host' => 'smtp.example.test', 'smtp_port' => 465, 'smtp_security' => 'ssl',
            'created_at' => time(), 'updated_at' => time(),
        ]);
    }
}
