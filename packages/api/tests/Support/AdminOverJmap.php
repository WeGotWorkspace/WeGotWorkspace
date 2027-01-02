<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * Users and Teams as the organization admin manages them (urn:wgw:jmap:admin, #3230), for
 * feature tests. Every write is one `AdminUser/set` or `AdminTeam/set`; the helpers return
 * the set response, and {@see assertAdminSetOk()} / {@see adminSetError()} read it.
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
}
