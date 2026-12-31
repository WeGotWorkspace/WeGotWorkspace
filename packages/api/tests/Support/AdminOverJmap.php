<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Http\JsonResponse;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * Users and Teams as the organization admin manages them (urn:wgw:jmap:admin, #3230), for
 * feature tests. Every write is one `AdminUser/set` or `AdminTeam/set`; the helpers return
 * the set response, and {@see assertAdminSetOk()} / {@see adminSetError()} read it.
 * Settings, security policy, storage, jobs, backups and the test mail (#3231) follow: each
 * sends one JMAP request as the token's user (account id `alice`, the admin of the role
 * matrix, unless named) and returns the method's answer, the object, or the SetError of a
 * refused write (null when it was applied).
 * Needs `withBearer()` from the test case.
 */
trait AdminOverJmap
{
    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    protected function adminJmap(string $token, array $calls): TestResponse
    {
        return $this->withBearer($token)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN],
            'methodCalls' => $calls,
        ]);
    }

    /**
     * One admin method call; returns its response arguments. Fails on a method error.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    protected function adminCall(string $token, string $accountId, string $method, array $args): array
    {
        $response = $this->adminJmap($token, [[$method, ['accountId' => $accountId, ...$args], 'c']])->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), (string) json_encode($response->json()));

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * One `AdminUser/set` create with id `new`.
     *
     * @param  array<string, mixed>  $user  username, password, displayName, email, teamIds, isAdmin
     * @return array<string, mixed>
     */
    protected function adminCreateUser(string $token, string $accountId, array $user): array
    {
        return $this->adminCall($token, $accountId, 'AdminUser/set', ['create' => ['new' => $user]]);
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    protected function adminUpdateUser(string $token, string $accountId, string $username, array $patch): array
    {
        return $this->adminCall($token, $accountId, 'AdminUser/set', ['update' => [$username => $patch]]);
    }

    /** @return array<string, mixed> */
    protected function adminDestroyUser(string $token, string $accountId, string $username): array
    {
        return $this->adminCall($token, $accountId, 'AdminUser/set', ['destroy' => [$username]]);
    }

    /** @return array<string, mixed> */
    protected function adminResetMfa(string $token, string $accountId, string $username): array
    {
        return $this->adminUpdateUser($token, $accountId, $username, ['mfaEnabled' => false]);
    }

    /**
     * One `AdminTeam/set` create with id `new`.
     *
     * @param  array<string, mixed>  $team  name (the slug), displayName, memberIds
     * @return array<string, mixed>
     */
    protected function adminCreateTeam(string $token, string $accountId, array $team): array
    {
        return $this->adminCall($token, $accountId, 'AdminTeam/set', ['create' => ['new' => $team]]);
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    protected function adminUpdateTeam(string $token, string $accountId, string $slug, array $patch): array
    {
        return $this->adminCall($token, $accountId, 'AdminTeam/set', ['update' => [$slug => $patch]]);
    }

    /** @return array<string, mixed> */
    protected function adminDestroyTeam(string $token, string $accountId, string $slug): array
    {
        return $this->adminCall($token, $accountId, 'AdminTeam/set', ['destroy' => [$slug]]);
    }

    /**
     * Adds (`true`) or removes (`false`) one member, as `PUT/DELETE admin/groups/{slug}/members/{username}` did.
     *
     * @return array<string, mixed>
     */
    protected function adminSetTeamMember(string $token, string $accountId, string $slug, string $username, bool $member = true): array
    {
        return $this->adminUpdateTeam($token, $accountId, $slug, ['memberIds/'.$username => $member ? true : null]);
    }

    /**
     * Every record of `AdminUser` or `AdminTeam`, by id.
     *
     * @return array<string, array<string, mixed>>
     */
    protected function adminRecords(string $token, string $accountId, string $type): array
    {
        $byId = [];
        foreach ((array) $this->adminCall($token, $accountId, $type.'/get', ['ids' => null])['list'] as $record) {
            $byId[(string) $record['id']] = (array) $record;
        }

        return $byId;
    }

    /**
     * Asserts the set did what was asked: every create, update and destroy went through.
     *
     * @param  array<string, mixed>  $set
     */
    protected function assertAdminSetOk(array $set): void
    {
        $json = (string) json_encode($set);
        $this->assertSame([], (array) ($set['notCreated'] ?? []), $json);
        $this->assertSame([], (array) ($set['notUpdated'] ?? []), $json);
        $this->assertSame([], (array) ($set['notDestroyed'] ?? []), $json);
    }

    /**
     * The one SetError of a refused set (create, update or destroy).
     *
     * @param  array<string, mixed>  $set
     * @return array<string, mixed>
     */
    protected function adminSetError(array $set): array
    {
        $errors = [...(array) ($set['notCreated'] ?? []), ...(array) ($set['notUpdated'] ?? []), ...(array) ($set['notDestroyed'] ?? [])];
        $this->assertCount(1, $errors, (string) json_encode($set));

        return (array) array_values($errors)[0];
    }

    /**
     * One method call: [response name, response arguments] (name `error` for a method error).
     *
     * @param  array<string, mixed>  $args
     * @return array{0: string, 1: array<string, mixed>}
     */
    protected function adminMethod(string $token, string $method, array $args = [], string $accountId = 'alice'): array
    {
        $response = $this->adminJmap($token, [[$method, ['accountId' => $accountId] + $args, 'c']])->assertOk();
        $first = $response->json('methodResponses.0');

        return [(string) $first[0], (array) $first[1]];
    }

    /**
     * The arguments of a method that must succeed.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    protected function adminOk(string $token, string $method, array $args = [], string $accountId = 'alice'): array
    {
        [$name, $result] = $this->adminMethod($token, $method, $args, $accountId);
        $this->assertSame($method, $name, 'Method error: '.json_encode($result));

        return $result;
    }

    /**
     * The one object of an admin singleton (AdminSettings, AdminSecurityPolicy, AdminStorage).
     *
     * @return array<string, mixed>
     */
    protected function adminSingleton(string $token, string $type, string $accountId = 'alice'): array
    {
        return (array) $this->adminOk($token, $type.'/get', ['ids' => ['singleton']], $accountId)['list'][0];
    }

    /**
     * Updates `singleton`; the SetError, or null when applied.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>|null
     */
    protected function adminSingletonUpdate(string $token, string $type, array $patch, string $accountId = 'alice'): ?array
    {
        $result = $this->adminOk($token, $type.'/set', ['update' => ['singleton' => $patch]], $accountId);

        return isset($result['notUpdated']['singleton']) ? (array) $result['notUpdated']['singleton'] : null;
    }

    /**
     * @return array<string, mixed>
     */
    protected function adminSettingsObject(string $token, string $accountId = 'alice'): array
    {
        return $this->adminSingleton($token, 'AdminSettings', $accountId);
    }

    /**
     * Saves settings as `PUT /admin/settings` did: `values` plus the clear flags.
     *
     * @param  array<string, mixed>  $values
     * @param  array<string, mixed>  $extra
     * @return array<string, mixed>|null
     */
    protected function saveAdminSettings(string $token, array $values, array $extra = []): ?array
    {
        return $this->adminSingletonUpdate($token, 'AdminSettings', ['values' => (object) $values] + $extra);
    }

    /**
     * An AdminJob (`update` or `search_reindex`).
     *
     * @param  list<string>|null  $properties
     * @return array<string, mixed>
     */
    protected function adminJob(string $token, string $id, ?array $properties = null): array
    {
        $args = ['ids' => [$id]] + ($properties !== null ? ['properties' => $properties] : []);

        return (array) $this->adminOk($token, 'AdminJob/get', $args)['list'][0];
    }

    /**
     * Starts a job; the SetError, or null when it ran.
     *
     * @param  array<string, mixed>  $object
     * @return array<string, mixed>|null
     */
    protected function startAdminJob(string $token, array $object): ?array
    {
        $result = $this->adminOk($token, 'AdminJob/set', ['create' => ['j' => $object]]);

        return isset($result['notCreated']['j']) ? (array) $result['notCreated']['j'] : null;
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>|null
     */
    protected function updateAdminJob(string $token, string $id, array $patch): ?array
    {
        $result = $this->adminOk($token, 'AdminJob/set', ['update' => [$id => $patch]]);

        return isset($result['notUpdated'][$id]) ? (array) $result['notUpdated'][$id] : null;
    }

    /**
     * @return list<array<string, mixed>>
     */
    protected function adminBackups(string $token): array
    {
        return (array) $this->adminOk($token, 'AdminBackup/get', ['ids' => null])['list'];
    }

    /**
     * @return array<string, mixed>|null
     */
    protected function destroyAdminBackup(string $token, string $name): ?array
    {
        $result = $this->adminOk($token, 'AdminBackup/set', ['destroy' => [$name]]);

        return isset($result['notDestroyed'][$name]) ? (array) $result['notDestroyed'][$name] : null;
    }

    /**
     * A user without the admin role names the capability: the request is refused whole
     * (`unknownCapability`, the capability is not in their Session), so no method runs.
     *
     * @param  array<string, mixed>  $args
     */
    protected function assertAdminCapabilityRefused(string $token, string $method, array $args = [], string $accountId = 'bob'): void
    {
        $this->adminJmap($token, [[$method, ['accountId' => $accountId] + $args, 'c']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    /**
     * `AdminSettings/get` as a JSON response, so path checks read as they did on the REST state.
     */
    protected function adminSettingsResponse(string $token, string $accountId = 'alice'): TestResponse
    {
        return TestResponse::fromBaseResponse(new JsonResponse($this->adminSettingsObject($token, $accountId)));
    }

    /**
     * `AdminSettings/set` shaped like the old `PUT /admin/settings` answer: 200 when applied,
     * otherwise the SetError's `status` with `{ error, code, type }`. A user without the admin
     * capability gets the request-level refusal (400 unknownCapability) as is.
     *
     * @param  array<string, mixed>  $patch  `values`, `clearSmtpPassword`, `clearTurnSecret`, `appUrl`, `updateChannel`
     */
    protected function adminSettingsPut(string $token, array $patch, string $accountId = 'alice'): TestResponse
    {
        if (isset($patch['values']) && is_array($patch['values'])) {
            $patch['values'] = (object) $patch['values'];
        }
        $response = $this->adminJmap($token, [['AdminSettings/set', ['accountId' => $accountId, 'update' => ['singleton' => $patch]], 'c']]);
        if ($response->status() !== 200) {
            return $response;
        }
        [$name, $result] = $response->json('methodResponses.0');
        if ($name === 'error') {
            return TestResponse::fromBaseResponse(new JsonResponse(['error' => $result['description'] ?? '', 'type' => $result['type'] ?? ''], $this->methodErrorStatus((string) ($result['type'] ?? ''))));
        }
        $error = $result['notUpdated']['singleton'] ?? null;
        if (is_array($error)) {
            return TestResponse::fromBaseResponse(new JsonResponse(
                ['error' => $error['description'] ?? '', 'code' => $error['code'] ?? null, 'type' => $error['type'] ?? ''],
                (int) ($error['status'] ?? 400),
            ));
        }

        return TestResponse::fromBaseResponse(new JsonResponse(['ok' => true]));
    }

    /**
     * `AdminMailDelivery/test` shaped like the old `POST /admin/mail-delivery/test` answer: the
     * method result with 200, or a method error as `{ error, type }` with the REST status.
     *
     * @param  array<string, mixed>  $args
     */
    protected function adminMailTest(string $token, array $args = [], string $accountId = 'alice'): TestResponse
    {
        $response = $this->adminJmap($token, [['AdminMailDelivery/test', ['accountId' => $accountId] + $args, 'c']]);
        if ($response->status() !== 200) {
            return $response;
        }
        [$name, $result] = $response->json('methodResponses.0');
        if ($name === 'error') {
            return TestResponse::fromBaseResponse(new JsonResponse(['error' => $result['description'] ?? '', 'type' => $result['type'] ?? ''], $this->methodErrorStatus((string) ($result['type'] ?? ''))));
        }

        return TestResponse::fromBaseResponse(new JsonResponse($result));
    }

    private function methodErrorStatus(string $type): int
    {
        return match ($type) {
            'forbidden', 'accountNotFound' => 403,
            'rateLimit' => 429,
            'serverFail' => 500,
            default => 400,
        };
    }
}
