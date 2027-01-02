<?php

declare(strict_types=1);

namespace Tests\Support\Teams;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;

/**
 * Team reads and member writes over JMAP (#3227), for tests that used `/teams/*`. The using
 * class signs in with `asUser($username)`.
 */
trait TeamsOverJmap
{
    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    protected function teamsJmap(string $username, array $calls): TestResponse
    {
        foreach ($calls as $i => $call) {
            $calls[$i][1] = ['accountId' => $username] + $call[1];
        }

        return $this->asUser($username)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::TEAMS],
            'methodCalls' => $calls,
        ])->assertOk();
    }

    /**
     * The Team as `$username` reads it, or null when it is `notFound`.
     *
     * @return array<string, mixed>|null
     */
    protected function teamAs(string $username, string $slug): ?array
    {
        $args = $this->teamsJmap($username, [['Team/get', ['ids' => [$slug]], 'c0']])->json('methodResponses.0.1');

        return $args['list'][0] ?? null;
    }

    /**
     * One `Team/set` update; the SetError when it was refused, null when it was applied.
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>|null
     */
    protected function updateTeamAs(string $username, string $slug, array $patch): ?array
    {
        $args = $this->teamsJmap($username, [['Team/set', ['update' => [$slug => $patch]], 'c0']])->json('methodResponses.0');
        $this->assertSame('Team/set', $args[0], (string) json_encode($args));
        if (array_key_exists($slug, $args[1]['updated'] ?? [])) {
            return null;
        }
        $this->assertArrayHasKey($slug, $args[1]['notUpdated'] ?? [], (string) json_encode($args));

        return $args[1]['notUpdated'][$slug];
    }

    /**
     * `TeamCandidate/query` and `TeamCandidate/get` in one request, as the app sends them.
     *
     * @return array{0: string, 1: array<string, mixed>, 2: array<string, mixed>|null} the query's response name and arguments, and the get's arguments
     */
    protected function searchCandidatesAs(string $username, string $slug, string $text): array
    {
        $responses = $this->teamsJmap($username, [
            ['TeamCandidate/query', ['filter' => ['teamId' => $slug, 'text' => $text]], 'q'],
            ['TeamCandidate/get', ['teamId' => $slug, '#ids' => ['resultOf' => 'q', 'name' => 'TeamCandidate/query', 'path' => '/ids']], 'g'],
        ])->json('methodResponses');

        return [$responses[0][0], $responses[0][1], $responses[1][0] === 'TeamCandidate/get' ? $responses[1][1] : null];
    }
}
