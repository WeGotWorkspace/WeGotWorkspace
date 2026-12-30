<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * `UserSettings/get` and `UserSettings/set` (urn:wgw:jmap:settings, #3221) for feature tests.
 * Needs `withBearer()` from the test case.
 */
trait SettingsOverJmap
{
    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    protected function settingsJmap(string $token, array $calls): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::SETTINGS],
            'methodCalls' => $calls,
        ]);
    }

    /**
     * The caller's `singleton` from `UserSettings/get`.
     *
     * @return array<string, mixed>
     */
    protected function userSettings(string $token, string $accountId): array
    {
        $response = $this->settingsJmap($token, [['UserSettings/get', ['accountId' => $accountId, 'ids' => null], 'g']])->assertOk();
        $this->assertSame('UserSettings/get', $response->json('methodResponses.0.0'), (string) json_encode($response->json()));

        return (array) $response->json('methodResponses.0.1.list.0');
    }

    /**
     * One `UserSettings/set` update of `singleton`; returns the response arguments.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    protected function updateUserSettings(string $token, string $accountId, array $patch): array
    {
        $response = $this->settingsJmap($token, [['UserSettings/set', ['accountId' => $accountId, 'update' => ['singleton' => $patch]], 's']])->assertOk();
        $this->assertSame('UserSettings/set', $response->json('methodResponses.0.0'), (string) json_encode($response->json()));

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * @param  array<string, mixed>  $set  from {@see updateUserSettings()}
     */
    protected function assertSettingsUpdated(array $set): void
    {
        $this->assertArrayHasKey('singleton', (array) $set['updated'], (string) json_encode($set));
    }

    /**
     * The SetError of a refused update.
     *
     * @param  array<string, mixed>  $set  from {@see updateUserSettings()}
     * @return array<string, mixed>
     */
    protected function settingsSetError(array $set): array
    {
        $error = ((array) $set['notUpdated'])['singleton'] ?? null;
        $this->assertIsArray($error, (string) json_encode($set));

        return $error;
    }
}
