<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Services\Drive\DriveService;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\Storage;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * Docs comment threads are keyed by doc path. A move must take them along on
 * every write surface, and a delete must drop them, or a file created later at
 * the old path inherits them.
 */
final class DocsThreadsDavMoveTest extends WgwDatabaseTestCase
{
    private const FROM = '/users/bob/docs/plan.md';

    private const TO = '/users/bob/docs/renamed.md';

    private string $dataDir = '';

    protected function setUp(): void
    {
        parent::setUp();

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->configureWgwJwtKeys();

        $installRoot = sys_get_temp_dir().'/wgw-threads-move-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $this->dataDir = $installRoot.'/wgw-content';
        mkdir($this->dataDir.'/files/users/bob/docs', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $this->dataDir);
        WgwInstallFixture::markInstalled($installRoot, $this->dataDir, 'bob');

        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $this->dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->configureWgwJwtKeys();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        WgwTestDisks::refresh($this->dataDir);

        $this->putDoc("# Plan\n\nInitial");
    }

    public function test_rest_rename_moves_threads(): void
    {
        $this->createThread(self::FROM);

        app(DriveService::class)->renameItem(['username' => 'bob', 'role' => 'user'], '/users/bob/docs', 'plan.md', 'renamed.md');

        $this->assertCount(1, $this->threadsAt(self::TO));
        $this->assertCount(0, $this->threadsAt(self::FROM));
    }

    public function test_webdav_move_moves_threads(): void
    {
        $this->createThread(self::FROM);

        $this->call('MOVE', '/files'.self::FROM, [], [], [], [
            ...$this->davAuth(),
            'HTTP_DESTINATION' => '/files'.self::TO,
        ])->assertSuccessful();

        $this->assertCount(1, $this->threadsAt(self::TO), 'thread should follow the doc to its new path');
        $this->assertCount(0, $this->threadsAt(self::FROM), 'thread should not stay on the old path');
    }

    public function test_webdav_delete_drops_threads_so_a_new_file_starts_clean(): void
    {
        $this->createThread(self::FROM);

        $this->call('DELETE', '/files'.self::FROM, [], [], [], $this->davAuth())->assertSuccessful();
        $this->putDoc("# A different doc\n");

        $this->assertCount(0, $this->threadsAt(self::FROM), 'a new file at the old path inherited the old threads');
    }

    private function createThread(string $path): void
    {
        $this->withBearer($this->issueBearerTokenFor('bob'))->postJson('/api/v1/files/threads?path='.urlencode($path), [
            'id' => '01J6Y6M0R2V9GKJ4W1T8Q3ZBAA',
            'kind' => 'comment',
            'body' => 'please clarify',
            'anchorText' => 'Plan',
            'anchorFrom' => 0,
            'anchorTo' => 4,
            'anchorOccurrence' => 0,
        ])->assertCreated();
        $this->assertCount(1, $this->threadsAt($path));
    }

    /** @return list<mixed> */
    private function threadsAt(string $path): array
    {
        /** @var list<mixed> $list */
        $list = $this->withBearer($this->issueBearerTokenFor('bob'))
            ->getJson('/api/v1/files/threads?path='.urlencode($path))
            ->assertOk()
            ->json('list');

        return $list;
    }

    private function putDoc(string $content): void
    {
        Storage::disk('wgw_files')->put('users/bob/docs/plan.md', $content);
    }

    /** @return array<string, string> */
    private function davAuth(): array
    {
        return ['HTTP_AUTHORIZATION' => 'Basic '.base64_encode('bob:secret')];
    }
}
