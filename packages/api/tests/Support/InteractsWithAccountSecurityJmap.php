<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Assert;

/**
 * Calls of the account-security JMAP types (#3229) for feature tests:
 * AppPassword, Device and McpGrant over `POST /api/v1/jmap`.
 */
trait InteractsWithAccountSecurityJmap
{
    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @param  array<string, string>  $headers
     */
    protected function securityJmap(string $token, array $calls, array $headers = []): TestResponse
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.$token, ...$headers])
            ->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE, JmapCapabilities::ACCOUNT_SECURITY],
                'methodCalls' => $calls,
            ]);
    }

    /**
     * One call; its answer. Fails when the answer is a method error.
     *
     * @param  array<string, mixed>  $args
     * @param  array<string, string>  $headers
     * @return array<string, mixed>
     */
    protected function securityCall(string $token, string $method, array $args, array $headers = []): array
    {
        $response = $this->securityJmap($token, [[$method, $args, 'c0']], $headers)->assertOk();
        Assert::assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * One call that must answer a method error; its error type.
     *
     * @param  array<string, mixed>  $args
     */
    protected function securityCallError(string $token, string $method, array $args): string
    {
        $response = $this->securityJmap($token, [[$method, $args, 'c0']])->assertOk();
        Assert::assertSame('error', $response->json('methodResponses.0.0'), (string) json_encode($response->json('methodResponses.0.1')));

        return (string) $response->json('methodResponses.0.1.type');
    }

    /** The caller's account id: the username in the token. */
    protected function securityAccount(string $token): string
    {
        $payload = explode('.', $token)[1] ?? '';
        $claims = json_decode((string) base64_decode(strtr($payload, '-_', '+/')), true);

        return is_array($claims) ? (string) ($claims['sub'] ?? '') : '';
    }

    /**
     * Every record of a type.
     *
     * @return list<array<string, mixed>>
     */
    protected function securityList(string $token, string $type): array
    {
        return array_values((array) $this->securityCall($token, $type.'/get', ['accountId' => $this->securityAccount($token), 'ids' => null])['list']);
    }

    /**
     * @param  array<string, mixed>  $args  create, update, destroy, ifInState
     * @param  array<string, string>  $headers
     * @return array<string, mixed>
     */
    protected function securitySet(string $token, string $type, array $args, array $headers = []): array
    {
        return $this->securityCall($token, $type.'/set', ['accountId' => $this->securityAccount($token), ...$args], $headers);
    }

    /**
     * Creates one app password; the created properties, `password` included.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    protected function createAppPasswordOverJmap(string $token, array $object): array
    {
        $answer = $this->securitySet($token, 'AppPassword', ['create' => ['n' => $object]]);
        Assert::assertArrayHasKey('n', (array) $answer['created'], (string) json_encode($answer['notCreated']));

        return (array) $answer['created']['n'];
    }

    /**
     * Tries one app password create; the SetError.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>
     */
    protected function refusedAppPasswordOverJmap(string $token, array $object): array
    {
        $answer = $this->securitySet($token, 'AppPassword', ['create' => ['n' => $object]]);
        Assert::assertArrayHasKey('n', (array) $answer['notCreated'], (string) json_encode($answer['created']));

        return (array) $answer['notCreated']['n'];
    }
}
