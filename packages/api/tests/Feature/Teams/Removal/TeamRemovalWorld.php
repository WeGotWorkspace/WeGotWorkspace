<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Chat\ChatGroupDefaultChannelProvisioner;
use App\Services\Contacts\AddressBookProvisioner;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\AdminOverJmap;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\Threads\ThreadsOverJmap;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * The world of the member-removal walk (#2887): Team T1 with A = bob (team admin) and
 * B = dave, one Team-owned Project "Launch", and C = fred, who is in no Team yet.
 * erin is in no Team at all; alice is organization admin.
 *
 * It is the Projects world on an installed data directory, so the walk can go over real
 * HTTP DAV (CalDAV, CardDAV, WebDAV) as well as REST and JMAP.
 */
trait TeamRemovalWorld
{
    use AdminOverJmap;
    use ProjectsWorld {
        setUpProjectsWorld as private seedProjectsWorld;
    }
    use TasksOverJmap;
    use ThreadsOverJmap;

    private string $installRoot = '';

    private string $orgAdminToken = '';

    /** @var array<string, mixed> */
    protected array $project = [];

    /** Laravel runs this by trait name, in place of the Projects world's own. */
    protected function setUpProjectsWorld(): void
    {
        $this->installRoot = sys_get_temp_dir().'/wgw-removal-root-'.uniqid('', true);
        $dataDir = $this->installRoot.'/wgw-content';
        File::ensureDirectoryExists($dataDir.'/files/groups');
        File::ensureDirectoryExists($dataDir.'/files/users');
        file_put_contents($this->installRoot.'/index.php', "<?php\n");
        WgwInstallFixture::bindInstallRoot($this->installRoot, $dataDir);
        WgwInstallFixture::markInstalled($this->installRoot, $dataDir, 'installer');
        config(['wgw.install_root' => $this->installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        WgwTestDisks::refresh($dataDir);

        $this->seedProjectsWorld();
        // The Admin fixtures pointed the disks at their own directory: back to the installed one.
        config(['wgw.install_root' => $this->installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwTestDisks::refresh($dataDir);
        $this->seedWgwUser('fred', displayName: 'Fred', email: 'fred@example.org');
        app(AddressBookProvisioner::class)->ensureForGroupPrincipal('principals/groups/t1', 'T1');
        app(UserCalendarCollectionsProvisioner::class)->ensureForGroupPrincipal('principals/groups/t1', 'T1');
        app(ChatGroupDefaultChannelProvisioner::class)->ensureForGroupSlugs(['t1']);
        $this->project = $this->createProject('bob', 't1', 'Launch');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        if ($this->installRoot !== '') {
            File::deleteDirectory($this->installRoot);
        }
        parent::tearDown();
    }

    protected function addToTeam(string $user): void
    {
        $this->assertAdminSetOk($this->adminSetTeamMember($this->orgAdminToken(), 'alice', 't1', $user, true));
    }

    protected function removeFromTeam(string $user): void
    {
        $this->assertAdminSetOk($this->adminSetTeamMember($this->orgAdminToken(), 'alice', 't1', $user, false));
    }

    /** The organization admin (alice) deletes T1. */
    protected function deleteTeam(): void
    {
        $this->assertAdminSetOk($this->adminDestroyTeam($this->orgAdminToken(), 'alice', 't1'));
    }

    private function orgAdminToken(): string
    {
        if ($this->orgAdminToken === '') {
            $this->orgAdminToken = $this->issueBearerTokenFor('alice');
        }

        return $this->orgAdminToken;
    }

    protected function resource(string $key): string
    {
        return (string) $this->project['resources'][$key];
    }

    /** One real HTTP DAV request as `$user` (password `secret`). */
    protected function dav(string $user, string $method, string $path, ?string $body = null, array $server = [], ?string $depth = null): TestResponse
    {
        $server['HTTP_AUTHORIZATION'] = 'Basic '.base64_encode($user.':secret');
        if ($depth !== null) {
            $server['HTTP_DEPTH'] = $depth;
        }
        if ($body !== null && ! in_array($method, ['PUT', 'POST', 'PATCH'], true)) {
            $server['CONTENT_LENGTH'] = (string) strlen($body);
        }

        return $this->call($method, $path, [], [], [], $server, $body);
    }

    protected function davBody(TestResponse $response): string
    {
        return $response->baseResponse instanceof StreamedResponse
            ? (string) $response->streamedContent()
            : (string) $response->getContent();
    }

    /** @var array<string, string> ids of what bob made in the Project before anyone else joined */
    protected array $made = [];

    /**
     * What A makes in every app, before C joins: an event, a task, a note, a chat message and a
     * contact (Team collections), a Drive file and a comment on it (the Project's folder).
     */
    protected function seedContentBeforeC(): void
    {
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Test//EN\r\nBEGIN:VEVENT\r\nUID:walk-event\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:Walk event\r\nDTSTART:20300304T100000Z\r\nDTEND:20300304T103000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->dav('bob', 'PUT', '/calendars/bob/team~t1~'.$this->resource('calendarId').'/walk-event.ics', $ics, ['CONTENT_TYPE' => 'text/calendar'])->assertCreated();

        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:walk-card\r\nFN:Walk Contact\r\nN:Contact;Walk;;;\r\nEND:VCARD\r\n";
        $this->dav('bob', 'PUT', '/addressbooks/bob/team~t1~default/walk-card.vcf', $vcard, ['CONTENT_TYPE' => 'text/vcard'])->assertCreated();

        $this->made['task'] = (string) $this->tasksAs('bob')->create([
            'title' => 'Walk task', 'taskListIds' => [$this->resource('taskListId') => true],
        ])->assertSucceeded()->json('id');
        $this->made['note'] = (string) $this->asUser('bob')->postJson('/api/v1/notes/items', [
            'notebookId' => $this->resource('notebookId'), 'title' => 'Walk note', 'body' => 'walk body',
        ])->assertCreated()->json('id');
        $this->made['message'] = (string) Str::ulid();
        $this->asUser('bob')->postJson('/api/v1/chat/channels/'.$this->resource('channelId').'/messages', [
            'id' => $this->made['message'], 'body' => 'walk message',
        ])->assertCreated();

        $this->dav('bob', 'PUT', '/files/groups/t1/Launch/plan.md', '# Walk plan', ['CONTENT_TYPE' => 'text/markdown'])->assertCreated();
        $this->threadsAs('bob')->createDocThread('/groups/t1/Launch/plan.md', [
            'id' => (string) Str::ulid(), 'kind' => 'comment', 'body' => 'walk comment', 'anchorText' => 'Walk',
        ])->assertSucceeded();
    }
}
