<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Settings\GroupDirectoryService;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Ownership\Actor;
use Tests\Support\Ownership\Outcome;
use Tests\Support\Ownership\OwnershipAssertions;
use Tests\Support\Ownership\OwnershipCase;
use Tests\Support\Ownership\OwnershipPrincipals;
use Tests\Support\Ownership\OwnershipSuite;
use Tests\Support\Ownership\OwnershipWorld;
use Tests\Support\Ownership\Scope;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for Teams over JMAP (#3227), the same rules the `/teams/*` routes had (#2278):
 *
 * - `crew` (OwnGroup): both actors are members, dave is its team admin.
 * - `outsiders` (OtherGroup): carol's Team; neither actor is in it.
 * - `alumni` (FormerGroup): the actor left after its token was issued; its team-admin row stays.
 *
 * A member reads the Teams they are in, and nothing else. Member writes and the candidate search
 * need the team-admin role of that Team; the member actor has none, so every write is `notFound`,
 * like an unknown Team. The admin actor is an organization admin: it reads and manages any Team by
 * id. Creating and deleting Teams is never allowed here (#3230).
 */
final class TeamsJmapOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;

    private const GET = 'JMAP Team/get';

    private const CHANGES = 'JMAP Team/changes';

    private const SET = 'JMAP Team/set';

    private const CANDIDATE_QUERY = 'JMAP TeamCandidate/query';

    private const CANDIDATE_GET = 'JMAP TeamCandidate/get';

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TEAMS];

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedOwnershipWorld();
    }

    public static function ownershipCases(): array
    {
        $cases = [];
        foreach ([self::GET, self::SET, self::CANDIDATE_QUERY, self::CANDIDATE_GET] as $op) {
            $memberReads = $op === self::GET;
            $cases[] = OwnershipCase::of($op, Actor::Member, Scope::OwnGroup, $memberReads ? Outcome::Allowed : Outcome::NotFound);
            $cases[] = OwnershipCase::of($op, Actor::Member, Scope::OtherGroup, Outcome::NotFound);
            $cases[] = OwnershipCase::of($op, Actor::Member, Scope::FormerGroup, Outcome::NotFound);
            foreach ([Scope::OwnGroup, Scope::OtherGroup, Scope::FormerGroup] as $scope) {
                $cases[] = OwnershipCase::of($op, Actor::Admin, $scope, Outcome::Allowed);
            }
            $cases[] = OwnershipCase::of($op, Actor::Member, Scope::OwnGroup, Outcome::AccountNotFound)->variant('foreign-account');
        }
        foreach (Actor::signedIn() as $actor) {
            // The account's Teams: only those the actor is in, whatever its role.
            $cases[] = OwnershipCase::of(self::CHANGES, $actor, Scope::OwnUser, Outcome::Allowed);
            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::None, Outcome::Forbidden)->variant('create');
            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OwnGroup, Outcome::Forbidden)->variant('destroy');
        }
        $cases[] = OwnershipCase::of(self::CHANGES, Actor::Member, Scope::OwnUser, Outcome::AccountNotFound)->variant('foreign-account');

        return $cases;
    }

    /**
     * @return iterable<string, array{0: OwnershipCase}>
     */
    public static function casesProvider(): iterable
    {
        foreach (self::ownershipCases() as $case) {
            yield $case->key() => [$case];
        }
    }

    #[DataProvider('casesProvider')]
    public function test_ownership_case(OwnershipCase $case): void
    {
        $this->runOwnershipCase($case, function () use ($case): void {
            $slug = match ($case->scope) {
                Scope::OtherGroup => OwnershipPrincipals::OUTSIDERS,
                Scope::FormerGroup => OwnershipPrincipals::ALUMNI,
                default => OwnershipPrincipals::CREW,
            };
            if ($case->scope === Scope::FormerGroup) {
                $this->leaveFormerGroup($case->actor);
            }
            $accountId = $case->variant === 'foreign-account' ? OwnershipPrincipals::DAVE : $this->accountIdFor($case->actor);

            match ($case->operation) {
                self::GET => $this->assertJmapGetOutcome($this->teamsCall($case, [['Team/get', ['accountId' => $accountId, 'ids' => [$slug]], 'c0']]), $slug, $case),
                self::CHANGES => $this->assertChanges($case, $accountId),
                self::SET => $this->assertSet($case, $accountId, $slug),
                self::CANDIDATE_QUERY => $this->assertCandidateQuery($case, $accountId, $slug),
                self::CANDIDATE_GET => $this->assertCandidateGet($case, $accountId, $slug),
            };
        });
    }

    private function assertChanges(OwnershipCase $case, string $accountId): void
    {
        $response = $this->teamsCall($case, [['Team/changes', ['accountId' => $accountId, 'sinceState' => '0:'], 'c0']]);
        if ($case->outcome === Outcome::AccountNotFound) {
            $this->assertJmapMethodError($response, 'accountNotFound', $case);

            return;
        }
        // Teams the actor is in, never carol's (an organization admin's role adds none).
        $created = $response->json('methodResponses.0.1.created');
        $this->assertContains(OwnershipPrincipals::CREW, $created, $case->key());
        $this->assertContains(OwnershipPrincipals::ALUMNI, $created, $case->key());
        $this->assertNotContains(OwnershipPrincipals::OUTSIDERS, $created, $case->key());
    }

    private function assertSet(OwnershipCase $case, string $accountId, string $slug): void
    {
        if ($case->variant === 'create') {
            $response = $this->teamsCall($case, [['Team/set', ['accountId' => $accountId, 'create' => ['t' => ['name' => 'New']]], 'c0']]);
            $this->assertJmapSetOutcome($response, 'create', 't', $case);

            return;
        }
        if ($case->variant === 'destroy') {
            $response = $this->teamsCall($case, [['Team/set', ['accountId' => $accountId, 'destroy' => [$slug]], 'c0']]);
            $this->assertJmapSetOutcome($response, 'destroy', $slug, $case);
            $this->assertNotSame([], $this->members($slug), $case->key().': the Team is still there.');

            return;
        }

        $newcomer = $slug === OwnershipPrincipals::OUTSIDERS ? OwnershipPrincipals::DAVE : OwnershipPrincipals::CAROL;
        $before = $this->members($slug);
        $response = $this->teamsCall($case, [['Team/set', ['accountId' => $accountId, 'update' => [$slug => ['members/'.$newcomer => (object) []]]], 'c0']]);
        $this->assertJmapSetOutcome($response, 'update', $slug, $case);
        $after = $this->members($slug);
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($newcomer, $after, $case->key());
        } else {
            $this->assertSame($before, $after, $case->key().': a refused write changes nothing.');
        }
    }

    private function assertCandidateQuery(OwnershipCase $case, string $accountId, string $slug): void
    {
        $response = $this->teamsCall($case, [['TeamCandidate/query', ['accountId' => $accountId, 'filter' => ['teamId' => $slug, 'text' => 'carol']], 'c0']]);
        match ($case->outcome) {
            Outcome::AccountNotFound => $this->assertJmapMethodError($response, 'accountNotFound', $case),
            // A Team the actor may not manage answers like an unknown one.
            Outcome::NotFound => $this->assertSame(
                $this->teamsCall($case, [['TeamCandidate/query', ['accountId' => $accountId, 'filter' => ['teamId' => 'no-such-team', 'text' => 'carol']], 'c0']])->json('methodResponses.0'),
                $response->json('methodResponses.0'),
                $case->key(),
            ),
            default => $this->assertSame([OwnershipPrincipals::CAROL], $response->json('methodResponses.0.1.ids'), $case->key()),
        };
    }

    private function assertCandidateGet(OwnershipCase $case, string $accountId, string $slug): void
    {
        $response = $this->teamsCall($case, [
            ['TeamCandidate/query', ['accountId' => $accountId, 'filter' => ['teamId' => $slug, 'text' => 'carol']], 'q'],
            ['TeamCandidate/get', ['accountId' => $accountId, 'teamId' => $slug, 'ids' => [OwnershipPrincipals::CAROL]], 'g'],
        ]);
        $this->assertJmapGetOutcome($response, OwnershipPrincipals::CAROL, $case, 1);

        // Without a search in the same request, nobody is found: the search budget bounds lookups.
        if ($case->outcome === Outcome::Allowed) {
            $alone = $this->teamsCall($case, [['TeamCandidate/get', ['accountId' => $accountId, 'teamId' => $slug, 'ids' => [OwnershipPrincipals::CAROL]], 'g']]);
            $this->assertSame([OwnershipPrincipals::CAROL], $alone->json('methodResponses.0.1.notFound'), $case->key());
        }
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function teamsCall(OwnershipCase $case, array $calls): TestResponse
    {
        return $this->jmapAs($case->actor, $calls, self::USING)->assertOk();
    }

    /**
     * @return list<string>
     */
    private function members(string $slug): array
    {
        $usernames = array_map(basename(...), app(GroupDirectoryService::class)->memberPrincipalUris(OwnershipPrincipals::groupUri($slug)));
        sort($usernames);

        return $usernames;
    }
}
