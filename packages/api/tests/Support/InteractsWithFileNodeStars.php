<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapCapabilities;
use App\Storage\StoragePaths;
use Illuminate\Testing\TestResponse;

/**
 * Stars over JMAP (#3222): the FileNode `isStarred` extension in place of the REST
 * `files/star` and `files/starred`. The helpers take the virtual paths the old tests used.
 */
trait InteractsWithFileNodeStars
{
    /** @var list<string> */
    private const STAR_USING = [
        JmapCapabilities::CORE,
        JmapCapabilities::FILENODE,
        JmapCapabilities::FILENODE_TREE,
        JmapCapabilities::FILENODE_STARS,
    ];

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    protected function starJmap(string $token, array $methodCalls): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => self::STAR_USING,
            'methodCalls' => $methodCalls,
        ]);
    }

    /** The FileNode id at a virtual path, indexing a file that is on disk but not yet seen. */
    protected function nodeIdAtPath(string $virtualPath): string
    {
        $key = app(StoragePaths::class)->virtualToStorageKey($virtualPath);
        $node = app(FileNodeIndexService::class)->liveOrDiscovered($key);
        $this->assertNotNull($node, 'No FileNode at '.$virtualPath);

        return (string) $node->node_id;
    }

    /**
     * FileNode/set `isStarred` on the node at `$virtualPath`, as `$accountId`.
     *
     * @return array<string, mixed> the FileNode/set response
     */
    protected function setStar(string $token, string $accountId, string $virtualPath, bool $starred): array
    {
        $id = $this->nodeIdAtPath($virtualPath);

        return (array) $this->starJmap($token, [
            ['FileNode/set', ['accountId' => $accountId, 'update' => [$id => ['isStarred' => $starred]]], 's0'],
        ])->assertOk()->json('methodResponses.0.1');
    }

    /** Stars or unstars and asserts the update landed. */
    protected function assertStarSet(string $token, string $accountId, string $virtualPath, bool $starred): void
    {
        $id = $this->nodeIdAtPath($virtualPath);
        $response = $this->setStar($token, $accountId, $virtualPath, $starred);
        $this->assertArrayHasKey($id, (array) ($response['updated'] ?? []), json_encode($response) ?: '');
    }

    /** Asserts the star update was refused with `$type` (notFound for a node the caller cannot see). */
    protected function assertStarRefused(string $token, string $accountId, string $virtualPath, bool $starred, string $type = 'notFound'): void
    {
        $id = $this->nodeIdAtPath($virtualPath);
        $response = $this->setStar($token, $accountId, $virtualPath, $starred);
        $this->assertSame($type, $response['notUpdated'][$id]['type'] ?? null, json_encode($response) ?: '');
    }

    /**
     * The caller's starred paths: FileNode/query { isStarred: true } and the nodes' `path`.
     *
     * @return list<string>
     */
    protected function starredPaths(string $token, string $accountId): array
    {
        $responses = $this->starJmap($token, [
            ['FileNode/query', ['accountId' => $accountId, 'filter' => ['isStarred' => true]], 'q0'],
            ['FileNode/get', [
                'accountId' => $accountId,
                '#ids' => ['resultOf' => 'q0', 'name' => 'FileNode/query', 'path' => '/ids'],
                'properties' => ['id', 'path', 'isStarred'],
            ], 'g0'],
        ])->assertOk()->json('methodResponses');

        $this->assertSame('FileNode/get', $responses[1][0] ?? null, json_encode($responses) ?: '');
        $paths = [];
        foreach ((array) $responses[1][1]['list'] as $node) {
            $this->assertTrue($node['isStarred']);
            $paths[] = (string) $node['path'];
        }

        return $paths;
    }
}
