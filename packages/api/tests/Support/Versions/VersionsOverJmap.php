<?php

declare(strict_types=1);

namespace Tests\Support\Versions;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;

/**
 * FileVersion calls for feature tests (#3225): one method per request, the
 * account is the token's user. `versionArgs()` returns the method's answer,
 * or the error invocation's arguments (with `type`).
 */
trait VersionsOverJmap
{
    /** @param  array<string, mixed>  $args */
    protected function versionsCall(string $token, string $accountId, string $method, array $args = []): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::VERSIONS],
            'methodCalls' => [[$method, ['accountId' => $accountId, ...$args], 'v0']],
        ]);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    protected function versionArgs(string $token, string $accountId, string $method, array $args = []): array
    {
        $response = $this->versionsCall($token, $accountId, $method, $args)->assertOk();
        $name = $response->json('methodResponses.0.0');
        $body = (array) $response->json('methodResponses.0.1');
        if ($name === 'error') {
            return $body;
        }
        $this->assertSame($method, $name);

        return $body;
    }

    /** @param  array<string, mixed>  $args */
    protected function versionResult(string $token, string $accountId, string $method, array $args = []): VersionCallResult
    {
        $response = $this->versionsCall($token, $accountId, $method, $args)->assertOk();

        return new VersionCallResult($response->json('methodResponses.0.0') === 'error', (array) $response->json('methodResponses.0.1'));
    }

    /**
     * Every record of one file's history, in list order, through query + get.
     *
     * @return list<array<string, mixed>>
     */
    protected function versionRecords(string $token, string $accountId, string $nodeId, int $position = 0, ?int $limit = null): array
    {
        $query = $this->versionArgs($token, $accountId, 'FileVersion/query', ['filter' => ['nodeId' => $nodeId], 'position' => $position, 'limit' => $limit]);
        $this->assertArrayHasKey('ids', $query, json_encode($query) ?: '');
        if ($query['ids'] === []) {
            return [];
        }
        $get = $this->versionArgs($token, $accountId, 'FileVersion/get', ['ids' => $query['ids']]);
        $this->assertSame([], $get['notFound']);

        return $get['list'];
    }

    /** The text of a version through its blob, as `/jmap/download` serves it. */
    protected function versionDownload(string $token, string $accountId, string $blobId): TestResponse
    {
        return $this->withBearer($token)->get('/api/v1/jmap/download/'.$accountId.'/'.$blobId.'/version.txt');
    }

    /** The blobId of a version, read as its owner sees it. */
    protected function versionBlobId(string $token, string $accountId, string $versionId): string
    {
        $get = $this->versionArgs($token, $accountId, 'FileVersion/get', ['ids' => [$versionId], 'properties' => ['blobId']]);
        $this->assertCount(1, $get['list'] ?? [], json_encode($get) ?: '');

        return (string) $get['list'][0]['blobId'];
    }
}
