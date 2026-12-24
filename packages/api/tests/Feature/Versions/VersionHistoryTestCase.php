<?php

declare(strict_types=1);

namespace Tests\Feature\Versions;

use App\Models\FileVersion;
use App\Models\JmapFileNode;
use App\Services\Jmap\FileNodes\FileNodeAccountSupport;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Versions\VersionContent;
use App\Services\Versions\WriteKind;
use App\Support\WgwSettings;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Defer\DeferredCallbackCollection;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\Support\SendsFramedCollaboration;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * Shared setup for version history tests (Epic #2399): alice's Drive, DAV
 * with basic auth, JMAP and collab saves with a bearer token.
 */
abstract class VersionHistoryTestCase extends WgwDatabaseTestCase
{
    use SendsFramedCollaboration;

    protected string $token = '';

    protected function setUp(): void
    {
        parent::setUp();
        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
        $this->seedWgwUser('alice', displayName: 'Alice');

        $installRoot = sys_get_temp_dir().'/wgw-versions-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir.'/files/users/alice', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir, 'alice');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        WgwTestDisks::refresh($dataDir);
        $this->configureWgwJwtKeys();
        $this->token = $this->issueBearerToken();
    }

    protected function files(): Filesystem
    {
        return Storage::disk('wgw_files');
    }

    protected function data(): Filesystem
    {
        return Storage::disk('wgw_data');
    }

    /** @param  array<string, string>  $server */
    protected function dav(string $method, string $path, ?string $content = null, array $server = []): TestResponse
    {
        return $this->call($method, '/files/'.ltrim($path, '/'), [], [], [], array_merge([
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('alice:secret'),
            'CONTENT_TYPE' => 'application/octet-stream',
        ], $server), $content);
    }

    protected function davMove(string $from, string $to, bool $overwrite = true): TestResponse
    {
        return $this->dav('MOVE', $from, null, [
            'HTTP_DESTINATION' => 'http://localhost/files/'.ltrim($to, '/'),
            'HTTP_OVERWRITE' => $overwrite ? 'T' : 'F',
        ]);
    }

    protected function collabSave(string $key, string $markdown, ?string $yjs = null): TestResponse
    {
        return $this->withBearer($this->token)
            ->putCollaboration('/api/v1/files/collaboration?path='.urlencode('/'.$key), $markdown, $yjs)
            ->assertOk();
    }

    /** @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls */
    protected function jmap(array $methodCalls): TestResponse
    {
        return $this->withBearer($this->token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE],
            'methodCalls' => $methodCalls,
        ]);
    }

    protected function uploadBlob(string $contents): string
    {
        return (string) $this->call(
            'POST',
            '/api/v1/jmap/upload/alice',
            server: $this->transformHeadersToServerVars([
                'Authorization' => 'Bearer '.$this->token,
                'Content-Type' => 'text/plain',
            ]),
            content: $contents,
        )->json('blobId');
    }

    protected function nodeId(string $key): string
    {
        app(FileNodeAccountSupport::class)->ensureAccountIndexed('alice');
        $index = app(FileNodeIndexService::class);
        $node = $index->liveByKey($key) ?? $index->recordCreate($key, null, null, WriteKind::Discovered);
        $this->assertNotNull($node, $key);

        return (string) $node->node_id;
    }

    protected function liveNode(string $key): JmapFileNode
    {
        $node = app(FileNodeIndexService::class)->liveByKey($key);
        $this->assertNotNull($node, $key);

        return $node;
    }

    /** @return list<FileVersion> sealed versions by seq, then the open head */
    protected function versionsOf(string $documentId): array
    {
        return array_values(FileVersion::query()
            ->where('document_id', $documentId)
            ->orderByRaw('seq is null')
            ->orderBy('seq')
            ->get()
            ->all());
    }

    /** @return list<string> the text of every version, sealed by seq then the head */
    protected function contentsOf(string $documentId): array
    {
        $reader = app(VersionContent::class);

        return array_map(static fn (FileVersion $v): string => $reader->of($v), $this->versionsOf($documentId));
    }

    protected function openHeadOf(string $documentId): ?FileVersion
    {
        return FileVersion::query()->where('document_id', $documentId)->where('kind', FileVersion::KIND_OPEN)->first();
    }

    /** Deferred callbacks of a direct service call (an HTTP call runs them at terminate). */
    protected function runDeferred(): void
    {
        app(DeferredCallbackCollection::class)->invoke();
    }
}
