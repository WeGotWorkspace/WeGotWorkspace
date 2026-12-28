<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;
use Illuminate\Testing\TestResponse;
use LogicException;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\Ownership\Actor;
use Tests\Support\Ownership\Outcome;
use Tests\Support\Ownership\OwnershipAssertions;
use Tests\Support\Ownership\OwnershipCase;
use Tests\Support\Ownership\OwnershipSuite;
use Tests\Support\Ownership\OwnershipWorld;
use Tests\Support\Ownership\Scope;
use Tests\Support\Ownership\SeedsTaskListOwnershipTargets;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for the JMAP Task methods (#3170 chunk C).
 *
 * Same targets and outcomes as the REST suite (TasksOwnershipTest): one list
 * holding one task per scope. A denied read answers as for an id that does
 * not exist; a denied write leaves the owner's view as it was.
 */
final class TasksJmapOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;
    use SeedsTaskListOwnershipTargets;

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    private const GET = 'JMAP Task/get';

    private const CHANGES = 'JMAP Task/changes';

    private const SET = 'JMAP Task/set';

    private const QUERY = 'JMAP Task/query';

    private const QUERY_CHANGES = 'JMAP Task/queryChanges';

    private const VISIBLE = [
        Scope::OwnUser, Scope::OwnGroup,
        Scope::UserToActorRead, Scope::UserToActorWrite,
        Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
        Scope::UserToActorGroup,
    ];

    private const READ_ONLY = [Scope::UserToActorRead, Scope::GroupToNonmemberRead];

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
                $read = $visible ? Outcome::Allowed : Outcome::NotFound;
                $write = ! $visible ? Outcome::NotFound : (in_array($scope, self::READ_ONLY, true) ? Outcome::Forbidden : Outcome::Allowed);

                foreach ([self::GET, self::CHANGES, self::QUERY] as $op) {
                    $cases[] = OwnershipCase::of($op, $actor, $scope, $read);
                }
                foreach (['create', 'update', 'destroy'] as $variant) {
                    $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $write)->variant($variant);
                }
            }

            // taskListIds moves a task: the actor's own task into the scope's
            // list, and the scope's task into the actor's own list.
            foreach ([Scope::OwnGroup, Scope::OtherUser, Scope::UserToActorRead, Scope::UserToActorWrite] as $scope) {
                $outcome = match ($scope) {
                    Scope::OwnGroup, Scope::UserToActorWrite => Outcome::Allowed,
                    Scope::UserToActorRead => Outcome::Forbidden,
                    default => Outcome::NotFound,
                };
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $outcome)->variant('move-into');
            }
            foreach ([Scope::OtherUser, Scope::UserToActorRead, Scope::UserToActorWrite] as $scope) {
                $outcome = match ($scope) {
                    Scope::UserToActorWrite => Outcome::Allowed,
                    Scope::UserToActorRead => Outcome::Forbidden,
                    default => Outcome::NotFound,
                };
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $outcome)->variant('move-out');
            }

            $cases[] = OwnershipCase::of(self::QUERY_CHANGES, $actor, Scope::OwnUser, Outcome::Allowed);
            $cases[] = OwnershipCase::of(self::QUERY_CHANGES, $actor, Scope::OtherUser, Outcome::NotFound);
        }

        // A foreign accountId is refused before any lookup.
        foreach ([self::GET, self::CHANGES, self::SET, self::QUERY, self::QUERY_CHANGES] as $op) {
            $cases[] = OwnershipCase::of($op, Actor::Member, Scope::OtherUser, Outcome::AccountNotFound)->variant('foreign-account');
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
        $target = $this->seedTarget($case->scope, $case->actor);

        match ($case->operation) {
            self::GET => $this->runGet($case, $target),
            self::CHANGES => $this->runChanges($case, $target),
            self::QUERY => $this->runQuery($case, $target),
            self::QUERY_CHANGES => $this->runQueryChanges($case, $target),
            self::SET => in_array($case->variant, ['move-into', 'move-out'], true) ? $this->runMove($case, $target) : $this->runSet($case, $target),
            default => throw new LogicException('No runner for '.$case->operation),
        };
    }

    // ---- Helpers ---------------------------------------------------------

    /**
     * @param  array<string, mixed>  $args
     * @return TestResponse<Response>
     */
    private function taskCall(OwnershipCase $case, string $method, array $args, string $owner): TestResponse
    {
        $accountId = $case->outcome === Outcome::AccountNotFound ? $owner : $this->accountIdFor($case->actor);

        return $this->jmapAs($case->actor, [[$method, ['accountId' => $accountId] + $args, 'c0']], self::USING);
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     * @return array<string, mixed>
     */
    private function ownerView(array $target): array
    {
        $task = $this->requestAsUsername($target['owner'], 'GET', '/tasks/items/'.$target['taskId']);
        $items = $this->requestAsUsername($target['owner'], 'GET', '/tasks/items?taskListId='.urlencode($target['ownerListId']));
        $ids = array_map(static fn (mixed $row): string => is_array($row) ? (string) ($row['id'] ?? '') : '', (array) $items->json('list'));
        sort($ids);

        return ['task' => [$task->getStatusCode(), $task->json('title'), $task->json('taskListId')], 'items' => $ids];
    }

    /**
     * @return list<string>
     */
    private static function ids(mixed $rows): array
    {
        return array_values(array_map(
            static fn (mixed $row): string => is_array($row) ? (string) ($row['id'] ?? '') : (string) $row,
            is_array($rows) ? $rows : [],
        ));
    }

    // ---- Runners ---------------------------------------------------------

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runGet(OwnershipCase $case, array $target): void
    {
        $accountId = $case->outcome === Outcome::AccountNotFound ? $target['owner'] : $this->accountIdFor($case->actor);
        $response = $this->jmapAs($case->actor, [
            ['Task/get', ['accountId' => $accountId, 'ids' => [$target['taskId']]], 'c0'],
            ['Task/get', ['accountId' => $accountId, 'ids' => null], 'c1'],
        ], self::USING);
        $this->assertJmapGetOutcome($response, $target['taskId'], $case);
        if ($case->outcome === Outcome::Allowed) {
            $this->assertSame('task '.$case->scope->value, $response->json('methodResponses.0.1.list.0.title'), $case->key());
            $this->assertSame([$target['actorListId'] => true], $response->json('methodResponses.0.1.list.0.taskListIds'), $case->key());
        }
        if ($case->outcome === Outcome::NotFound) {
            $this->assertIdsAbsent([$target['taskId']], self::ids($response->json('methodResponses.1.1.list')), $case->key());
        }
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runChanges(OwnershipCase $case, array $target): void
    {
        $response = $this->taskCall($case, 'Task/changes', ['sinceState' => '0'], $target['owner']);
        if ($case->outcome === Outcome::AccountNotFound) {
            $this->assertJmapMethodError($response, 'accountNotFound', $case);

            return;
        }

        $this->assertSame('Task/changes', $response->json('methodResponses.0.0'), $case->key().': '.$response->getContent());
        $args = (array) $response->json('methodResponses.0.1');
        $ids = array_merge(self::ids($args['created'] ?? []), self::ids($args['updated'] ?? []), self::ids($args['destroyed'] ?? []));
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($target['taskId'], $ids, $case->key());

            return;
        }
        $this->assertIdsAbsent([$target['taskId']], $ids, $case->key());
    }

    /**
     * Denied: the list filter answers exactly as for a list that does not
     * exist, and an unfiltered query leaves the task out.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runQuery(OwnershipCase $case, array $target): void
    {
        $accountId = $case->outcome === Outcome::AccountNotFound ? $target['owner'] : $this->accountIdFor($case->actor);
        $response = $this->jmapAs($case->actor, [
            ['Task/query', ['accountId' => $accountId, 'filter' => ['inTaskList' => $target['actorListId']]], 'c0'],
            ['Task/query', ['accountId' => $accountId, 'filter' => ['inTaskList' => 'no-such-list']], 'c1'],
            ['Task/query', ['accountId' => $accountId], 'c2'],
        ], self::USING);
        if ($case->outcome === Outcome::AccountNotFound) {
            $this->assertJmapMethodError($response, 'accountNotFound', $case);

            return;
        }

        $response->assertOk();
        $this->assertSame('Task/query', $response->json('methodResponses.0.0'), $case->key().': '.$response->getContent());
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($target['taskId'], (array) $response->json('methodResponses.0.1.ids'), $case->key());
            $this->assertContains($target['taskId'], (array) $response->json('methodResponses.2.1.ids'), $case->key());

            return;
        }

        $hidden = (array) $response->json('methodResponses.0.1');
        $unknown = (array) $response->json('methodResponses.1.1');
        $this->assertSame([$unknown['ids'] ?? null, $unknown['total'] ?? null], [$hidden['ids'] ?? null, $hidden['total'] ?? null], $case->key().': hidden and unknown lists answer differently.');
        $this->assertIdsAbsent([$target['taskId']], self::ids($response->json('methodResponses.2.1.ids')), $case->key());
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runQueryChanges(OwnershipCase $case, array $target): void
    {
        $response = $this->taskCall($case, 'Task/queryChanges', [
            'sinceQueryState' => '0',
            'filter' => ['inTaskList' => $target['actorListId']],
        ], $target['owner']);
        $type = $case->outcome === Outcome::AccountNotFound ? 'accountNotFound' : 'cannotCalculateChanges';
        $this->assertJmapMethodError($response, $type, $case);
        $this->assertStringNotContainsString($target['taskId'], (string) $response->getContent(), $case->key());
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runSet(OwnershipCase $case, array $target): void
    {
        [$operation, $id, $args] = match ($case->variant) {
            'create' => ['create', 'n', ['create' => ['n' => ['@type' => 'Task', 'title' => 'created by actor', 'taskListIds' => [$target['actorListId'] => true]]]]],
            'update', 'foreign-account' => ['update', $target['taskId'], ['update' => [$target['taskId'] => ['title' => 'patched by actor']]]],
            'destroy' => ['destroy', $target['taskId'], ['destroy' => [$target['taskId']]]],
            default => throw new LogicException('No Task/set variant '.$case->variant),
        };
        $send = fn (): TestResponse => $this->taskCall($case, 'Task/set', $args, $target['owner']);

        if ($case->outcome === Outcome::Allowed) {
            $this->assertJmapSetOutcome($send(), $operation, $id, $case);

            return;
        }

        $response = $this->assertUnchanged(fn () => $this->ownerView($target), $send, $case->key());
        $this->assertJmapSetOutcome($response, $operation, $id, $case);
    }

    /**
     * move-into: the actor's own task moves into the scope's list.
     * move-out: the scope's task moves into the actor's own list.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runMove(OwnershipCase $case, array $target): void
    {
        $self = $this->usernameFor($case->actor);
        $ownListId = $this->createList($self, 'own list for move', null);
        $ownTaskId = $this->createTask($self, $ownListId, 'own task for move');
        [$taskId, $destination] = $case->variant === 'move-into'
            ? [$ownTaskId, $target['actorListId']]
            : [$target['taskId'], $ownListId];
        $send = fn (): TestResponse => $this->taskCall($case, 'Task/set', ['update' => [$taskId => ['taskListIds' => [$destination => true]]]], $target['owner']);

        if ($case->outcome === Outcome::Allowed) {
            $this->assertJmapSetOutcome($send(), 'update', $taskId, $case);
            $listId = $case->variant === 'move-into' ? $target['ownerListId'] : $ownListId;
            $owner = $case->variant === 'move-into' ? $target['owner'] : $self;
            $items = $this->requestAsUsername($owner, 'GET', '/tasks/items?taskListId='.urlencode($listId))->assertOk();
            $this->assertContains($taskId, self::ids($items->json('list')), $case->key().': task not in the destination.');

            return;
        }

        $ownItems = fn (): array => self::ids($this->requestAsUsername($self, 'GET', '/tasks/items?taskListId='.urlencode($ownListId))->json('list'));
        $response = $this->assertUnchanged(
            fn (): array => ['owner' => $this->ownerView($target), 'own' => $ownItems()],
            $send,
            $case->key(),
        );
        $this->assertJmapSetOutcome($response, 'update', $taskId, $case);
    }
}
