<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;

/**
 * Calls of the admin JMAP types (urn:wgw:jmap:admin, Epic #3216) for feature tests, over
 * `POST /api/v1/jmap`. The account is the username in the bearer token.
 */
trait InteractsWithAdminJmap
{
    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    protected function adminJmap(string $token, array $calls): TestResponse
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN],
                'methodCalls' => $calls,
            ]);
    }

    /**
     * One call; its answer. Fails when the answer is a method error.
     *
     * @param  array<string, mixed>  $args  without accountId
     * @return array<string, mixed>
     */
    protected function adminCall(string $token, string $method, array $args = []): array
    {
        $response = $this->adminJmap($token, [[$method, ['accountId' => $this->adminAccount($token), ...$args], 'c0']])->assertOk();
        Assert::assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * Every record of a type, through `/query` (with a filter) or `/get`.
     *
     * @param  array<string, string>|null  $filter
     * @return list<array<string, mixed>>
     */
    protected function adminList(string $token, string $type, ?array $filter = null): array
    {
        $ids = null;
        if ($filter !== null) {
            $ids = $this->adminCall($token, $type.'/query', ['filter' => $filter])['ids'];
        }

        return array_values((array) $this->adminCall($token, $type.'/get', ['ids' => $ids])['list']);
    }

    /**
     * @param  array<string, mixed>  $args  create, update, destroy, ifInState
     * @return array<string, mixed>
     */
    protected function adminSet(string $token, string $type, array $args): array
    {
        return $this->adminCall($token, $type.'/set', $args);
    }

    /**
     * Creates one record; its created properties.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    protected function adminCreate(string $token, string $type, array $object): array
    {
        $answer = $this->adminSet($token, $type, ['create' => ['n' => $object]]);
        Assert::assertArrayHasKey('n', (array) $answer['created'], (string) json_encode($answer['notCreated']));

        return (array) $answer['created']['n'];
    }

    /**
     * Tries one create; the SetError.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    protected function adminCreateRefused(string $token, string $type, array $object): array
    {
        $answer = $this->adminSet($token, $type, ['create' => ['n' => $object]]);
        Assert::assertArrayHasKey('n', (array) $answer['notCreated'], (string) json_encode($answer['created']));

        return (array) $answer['notCreated']['n'];
    }

    /**
     * Applies one patch; what the server changed beyond it (null when nothing).
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>|null
     */
    protected function adminUpdate(string $token, string $type, string $id, array $patch): ?array
    {
        $answer = $this->adminSet($token, $type, ['update' => [$id => $patch]]);
        Assert::assertArrayHasKey($id, (array) $answer['updated'], (string) json_encode($answer['notUpdated']));

        return $answer['updated'][$id];
    }

    /**
     * Tries one patch; the SetError.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    protected function adminUpdateRefused(string $token, string $type, string $id, array $patch): array
    {
        $answer = $this->adminSet($token, $type, ['update' => [$id => $patch]]);
        Assert::assertArrayHasKey($id, (array) $answer['notUpdated'], (string) json_encode($answer['updated']));

        return (array) $answer['notUpdated'][$id];
    }

    protected function adminDestroy(string $token, string $type, string $id): void
    {
        $answer = $this->adminSet($token, $type, ['destroy' => [$id]]);
        Assert::assertSame([$id], $answer['destroyed'], (string) json_encode($answer['notDestroyed']));
    }

    /**
     * Tries one destroy; the SetError.
     *
     * @return array<string, mixed>
     */
    protected function adminDestroyRefused(string $token, string $type, string $id): array
    {
        $answer = $this->adminSet($token, $type, ['destroy' => [$id]]);
        Assert::assertArrayHasKey($id, (array) $answer['notDestroyed'], (string) json_encode($answer['destroyed']));

        return (array) $answer['notDestroyed'][$id];
    }

    /** The caller's account id: the username in the token. */
    protected function adminAccount(string $token): string
    {
        $payload = explode('.', $token)[1] ?? '';
        $claims = json_decode((string) base64_decode(strtr($payload, '-_', '+/')), true);

        return is_array($claims) ? (string) ($claims['sub'] ?? '') : '';
    }
}
