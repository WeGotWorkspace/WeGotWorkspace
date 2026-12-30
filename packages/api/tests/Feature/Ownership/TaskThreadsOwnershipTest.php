<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Models\ThreadIndex;
use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;
use Illuminate\Testing\TestResponse;
use LogicException;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Ownership\Actor;
use Tests\Support\Ownership\Outcome;
use Tests\Support\Ownership\OwnershipAssertions;
use Tests\Support\Ownership\OwnershipCase;
use Tests\Support\Ownership\OwnershipSuite;
use Tests\Support\Ownership\OwnershipWorld;
use Tests\Support\Ownership\Scope;
use Tests\Support\Ownership\SeedsTaskListOwnershipTargets;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for the JMAP ThreadEntry methods on the `task` subject type
 * (#2173, over JMAP since #3224). Access follows the task's list: whoever sees
 * the task reads its thread, write access posts, read-only access is forbidden
 * every write, and everyone else gets notFound (a query or queryChanges of a
 * thread the caller cannot read is the method error `forbidden`). Each case seeds
 * one list with one task and one comment by the list owner. Every row has the variant
 * `task` (a write `task-<write>`), apart from the Docs rows of DocsThreadsSearchOwnershipTest.
 */
final class TaskThreadsOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;
    use SeedsTaskListOwnershipTargets;

    private const QUERY = 'JMAP ThreadEntry/query';

    private const QUERY_CHANGES = 'JMAP ThreadEntry/queryChanges';

    private const GET = 'JMAP ThreadEntry/get';

    private const CHANGES = 'JMAP ThreadEntry/changes';

    private const SET = 'JMAP ThreadEntry/set';

    /** ThreadEntry/set writes: a comment, an edit and a delete of the actor's own entry, a reaction. */
    private const WRITES = ['create', 'edit', 'destroy', 'react'];

    private const VISIBLE = [
        Scope::OwnUser, Scope::OwnGroup,
        Scope::UserToActorRead, Scope::UserToActorWrite,
        Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
        Scope::UserToActorGroup,
    ];

    private const READ_ONLY = [Scope::UserToActorRead, Scope::GroupToNonmemberRead];

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3';

    private int $ulidCounter = 0;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedOwnershipWorld();
        $this->setAppSetting(WgwSettings::TASKS_ENABLED, true);
    }

    public static function ownershipCases(): array
    {
        $cases = [];
        $scopes = [
            Scope::OwnUser, Scope::OwnGroup, Scope::OtherUser, Scope::OtherGroup, Scope::FormerGroup,
            Scope::UserToActorRead, Scope::UserToActorWrite,
            Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
            Scope::UserToActorGroup, Scope::GrantRevoked, Scope::GrantDismissed,
        ];
        foreach (Actor::signedIn() as $actor) {
            foreach ($scopes as $scope) {
                $visible = in_array($scope, self::VISIBLE, true);
                $readOnly = in_array($scope, self::READ_ONLY, true);
                foreach ([self::QUERY, self::QUERY_CHANGES, self::GET, self::CHANGES] as $op) {
                    $cases[] = OwnershipCase::of($op, $actor, $scope, $visible ? Outcome::Allowed : Outcome::NotFound)->variant('task');
                }
                foreach (self::WRITES as $write) {
                    $cases[] = OwnershipCase::of(self::SET, $actor, $scope, ! $visible ? Outcome::NotFound : ($readOnly ? Outcome::Forbidden : Outcome::Allowed))
                        ->variant('task-'.$write);
                }
            }
        }
        foreach ([self::QUERY, self::QUERY_CHANGES, self::GET, self::CHANGES, self::SET] as $op) {
            $cases[] = OwnershipCase::of($op, Actor::Anonymous, Scope::OtherUser, Outcome::Unauthenticated)->variant('task');
        }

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
        $this->runOwnershipCase($case, fn () => $this->runCase($case));
    }

    private function runCase(OwnershipCase $case): void
    {
        if ($case->outcome === Outcome::Unauthenticated) {
            $method = substr($case->operation, strlen('JMAP '));
            $response = $this->jmapAs(Actor::Anonymous, [[$method, ['accountId' => 'carol'], 'c0']], [JmapCapabilities::CORE, JmapCapabilities::THREADS]);
            $this->assertRestOutcome($response, $case);

            return;
        }

        $target = $this->seedTarget($case->scope, $case->actor);
        $actor = $this->threadsFor($case->actor);
        $owner = $this->ownerThreads($target['owner']);
        $accountState = $actor->state();
        $queryState = (string) $owner->entries('task', $target['taskId'])->assertSucceeded()->json('state');
        $ownerEntry = (string) $owner->post('task', $target['taskId'], ['id' => $this->ulid(), 'body' => 'owner comment'])
            ->assertSucceeded()
            ->json('id');

        match ($case->operation) {
            self::QUERY => $this->assertRead($case, $actor->entries('task', $target['taskId']), fn (TasksJmapResult $r) => $this->assertSame('owner comment', $r->json('list.0.body'), $case->key())),
            self::QUERY_CHANGES => $this->assertRead($case, $actor->changes('task', $target['taskId'], $queryState), fn (TasksJmapResult $r) => $this->assertContains($ownerEntry, (array) $r->json('changed'), $case->key())),
            self::GET => $this->assertGet($case, $actor, $ownerEntry),
            self::CHANGES => $this->assertAccountChanges($case, $actor, $accountState, $ownerEntry),
            self::SET => $this->runSet($case, $actor, $target, $ownerEntry),
            default => throw new LogicException('No runner for '.$case->operation),
        };
    }

    /**
     * A query or queryChanges: the owner's comment when readable, else the method error `forbidden`.
     *
     * @param  \Closure(TasksJmapResult): void  $allowed
     */
    private function assertRead(OwnershipCase $case, TasksJmapResult $result, \Closure $allowed): void
    {
        if ($case->outcome === Outcome::Allowed) {
            $result->assertSucceeded();
            $allowed($result);

            return;
        }
        $result->assertSetError('forbidden');
        $this->assertStringNotContainsString('owner comment', (string) json_encode($result->jmap()), $case->key());
    }

    private function assertGet(OwnershipCase $case, ThreadsJmapClient $actor, string $ownerEntry): void
    {
        $result = $actor->getAnswer([$ownerEntry])->assertSucceeded();
        $listed = array_column((array) $result->json('list'), 'id');
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($ownerEntry, $listed, $case->key());

            return;
        }
        $this->assertSame([], $listed, $case->key());
        $this->assertContains($ownerEntry, (array) $result->json('notFound'), $case->key());
    }

    private function assertAccountChanges(OwnershipCase $case, ThreadsJmapClient $actor, string $since, string $ownerEntry): void
    {
        $result = $actor->accountChanges($since)->assertSucceeded();
        $ids = array_map('strval', [...(array) $result->json('created'), ...(array) $result->json('updated')]);
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($ownerEntry, $ids, $case->key());

            return;
        }
        $this->assertIdsAbsent([$ownerEntry], $ids, $case->key());
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runSet(OwnershipCase $case, ThreadsJmapClient $actor, array $target, string $ownerEntry): void
    {
        $write = substr((string) $case->variant, strlen('task-'));
        $entryId = $ownerEntry;
        if ($case->outcome === Outcome::Allowed && in_array($write, ['edit', 'destroy'], true)) {
            // Edit and delete are the author's own: the actor writes one first.
            $entryId = (string) $actor->post('task', $target['taskId'], ['id' => $this->ulid(), 'body' => 'actor comment'])
                ->assertSucceeded()
                ->json('id');
        }
        $send = fn (): TasksJmapResult => match ($write) {
            'create' => $actor->post('task', $target['taskId'], ['id' => $this->ulid(), 'body' => 'actor writes']),
            'edit' => $actor->edit($entryId, 'edited'),
            'destroy' => $actor->delete($entryId),
            'react' => $actor->react($entryId, '👍'),
            default => throw new LogicException('No ThreadEntry/set write '.$write),
        };

        if ($case->outcome === Outcome::Allowed) {
            $send()->assertSucceeded();

            return;
        }

        $result = $this->assertUnchanged(fn () => $this->threadSnapshot($target), $send, $case->key());
        $result->assertSetError($case->outcome === Outcome::Forbidden ? 'forbidden' : 'notFound');
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     * @return array<string, mixed>
     */
    private function threadSnapshot(array $target): array
    {
        return [
            'rows' => ThreadIndex::query()->orderBy('uid')->get(['uid', 'modseq'])->toArray(),
            'thread' => $this->ownerThreads($target['owner'])->entries('task', $target['taskId'])->json('list'),
        ];
    }

    private function threadsFor(Actor $actor): ThreadsJmapClient
    {
        return new ThreadsJmapClient($this->accountIdFor($actor), fn (array $body): TestResponse => $this->requestAs($actor, 'POST', '/jmap', $body));
    }

    private function ownerThreads(string $username): ThreadsJmapClient
    {
        return new ThreadsJmapClient($username, fn (array $body): TestResponse => $this->requestAsUsername($username, 'POST', '/jmap', $body));
    }

    private function ulid(): string
    {
        return self::ULID_PREFIX.str_pad(strtoupper(base_convert((string) ++$this->ulidCounter, 10, 32)), 4, '0', STR_PAD_LEFT);
    }
}
