<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Dav\SabreServerFactory;
use App\Models\CalendarInstance;
use App\Models\GroupMember;
use App\Models\Principal;
use App\Services\Auth\AppPasswordService;
use Sabre\DAV\Exception as SabreDavException;
use Sabre\HTTP\Request as SabreRequest;
use Sabre\HTTP\Response as SabreResponse;
use Tests\Support\FederationHostFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk B: the collaborator grant is web only. DAV lists none of the Project's
 * collections for a federated collaborator: their app password opens no DAV path, no share row
 * and no group membership is written for them, and no class under `app/Dav` reads the grant, so
 * this holds when federated users get DAV later.
 */
final class ProjectCollaboratorDavInvisibleTest extends WgwDatabaseTestCase
{
    use FederationHostFixtures;
    use ProjectsWorld;

    private string $federated;

    private string $password;

    /** @var array<string, string> */
    private array $resources;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->federated = $this->federatedPerson($this->approvedPartner())->username;
        $project = $this->createProject('bob', 't1', 'Launch');
        /** @var array<string, string> $resources */
        $resources = $project['resources'];
        $this->resources = $resources;
        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['username' => $this->federated])->assertCreated();
        $this->password = $this->app->make(AppPasswordService::class)->create($this->federated, 'Thunderbird')['password'];
    }

    protected function tearDown(): void
    {
        unset($_SERVER['HTTP_AUTHORIZATION']);
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_the_app_password_opens_no_dav_path_for_a_collaborator(): void
    {
        // Today no password verifies for a federated user over DAV at all (#2569), so the
        // collaborator's app password lists nothing, the Project's collections included.
        $home = $this->dav('PROPFIND', '/calendars/'.$this->federated, $this->displayNameBody(), ['Depth' => '1', 'Content-Type' => 'application/xml']);
        $this->assertSame(401, $home['status'], $home['body']);
        foreach (['calendarId', 'taskListId', 'notebookId', 'channelId'] as $key) {
            $team = $this->dav('PROPFIND', '/calendars/groups/t1/'.$this->resources[$key], $this->displayNameBody(), ['Depth' => '0']);
            $this->assertNotSame(207, $team['status'], $key);
        }
        $this->assertNotSame(207, $this->dav('PROPFIND', '/files/groups/t1/Launch', $this->displayNameBody(), ['Depth' => '1'])['status']);
    }

    public function test_no_dav_visible_row_is_written_for_a_collaborator(): void
    {
        // What the DAV tree reads: instances under the user's principal, group membership, and
        // sharee rows pointing at the user. The grant writes none of them.
        $principalUri = 'principals/'.$this->federated;
        $this->assertFalse(CalendarInstance::query()->where('principaluri', $principalUri)
            ->whereIn('calendarid', CalendarInstance::query()->where('principaluri', 'principals/groups/t1')->pluck('calendarid'))
            ->exists());
        $this->assertFalse(CalendarInstance::query()->where('share_href', 'mailto:'.$this->federated)->exists());
        $principal = Principal::forUsername($this->federated);
        $this->assertNotNull($principal);
        $this->assertFalse(GroupMember::query()->where('member_id', $principal->id)->exists());
    }

    public function test_no_dav_code_reads_the_collaborator_grant(): void
    {
        $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(app_path('Dav'), \FilesystemIterator::SKIP_DOTS));
        foreach ($files as $file) {
            if (! $file instanceof \SplFileInfo || $file->getExtension() !== 'php') {
                continue;
            }
            $source = (string) file_get_contents($file->getPathname());
            foreach (['ProjectCollaboratorGrants', 'ProjectCollaborator', 'project_collaborators', 'CalendarCollectionAccess'] as $needle) {
                $this->assertStringNotContainsString($needle, $source, $file->getPathname());
            }
        }
    }

    private function displayNameBody(): string
    {
        return '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>';
    }

    /**
     * @param  array<string, string>  $headers
     * @return array{status: int, body: string}
     */
    private function dav(string $method, string $path, string $body = '', array $headers = []): array
    {
        $auth = 'Basic '.base64_encode($this->federated.':'.$this->password);
        $_SERVER['HTTP_AUTHORIZATION'] = $auth;
        $server = $this->app->make(SabreServerFactory::class)->create();
        $request = new SabreRequest($method, $path, ['Authorization' => $auth, ...$headers], $body);
        $request->setBaseUrl('/');
        $response = new SabreResponse;
        $server->httpRequest = $request;
        $server->httpResponse = $response;
        try {
            $server->invokeMethod($request, $response, false);
        } catch (SabreDavException $e) {
            return ['status' => $e->getHTTPCode(), 'body' => $e->getMessage()];
        }
        $status = $response->getStatus();

        return ['status' => is_int($status) ? $status : 500, 'body' => (string) $response->getBodyAsString()];
    }
}
