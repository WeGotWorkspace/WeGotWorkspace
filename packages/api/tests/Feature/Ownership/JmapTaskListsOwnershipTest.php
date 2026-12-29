<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;
use Illuminate\Testing\TestResponse;
use LogicException;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Ownership\Actor;
use Tests\Support\Ownership\Outcome;
use Tests\Support\Ownership\OwnershipAssertions;
use Tests\Support\Ownership\OwnershipCase;
use Tests\Support\Ownership\OwnershipPrincipals;
use Tests\Support\Ownership\OwnershipSuite;
use Tests\Support\Ownership\OwnershipWorld;
use Tests\Support\Ownership\Scope;
use Tests\Support\Ownership\SeedsTaskListOwnershipTargets;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for JMAP TaskList and TaskNotification (#3170 chunk B).
 *
 * The same targets and outcomes as the REST task-list rows in TasksOwnershipTest:
 * a sharee reaches its own copy, an invisible list is notFound, a sharee may
 * rename but not reshare, and a sharee's destroy dismisses. A foreign accountId
 * is refused before any lookup. TaskNotification keeps nothing, so the actor's
 * own account answers empty.
 */
final class JmapTaskListsOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;
    use SeedsTaskListOwnershipTargets;

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    private const GET = 'JMAP TaskList/get';

    private const CHANGES = 'JMAP TaskList/changes';

    private const SET = 'JMAP TaskList/set';

    private const NOTIFICATION_OPS = [
        'JMAP TaskNotification/get',
        'JMAP TaskNotification/changes',
        'JMAP TaskNotification/set',
        'JMAP TaskNotification/query',
        'JMAP TaskNotification/queryChanges',
    ];

    private const VISIBLE = [
        Scope::OwnUser, Scope::OwnGroup,
        Scope::UserToActorRead, Scope::UserToActorWrite,
        Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
        Scope::UserToActorGroup,
    ];

    private const SHAREE = [
        Scope::UserToActorRead, Scope::UserToActorWrite,
        Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
        Scope::UserToActorGroup,
    ];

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
                $sharee = in_array($scope, self::SHAREE, true);
                $read = $visible ? Outcome::Allowed : Outcome::NotFound;

                $cases[] = OwnershipCase::of(self::GET, $actor, $scope, $read);
                $cases[] = OwnershipCase::of(self::CHANGES, $actor, $scope, $read);
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $read)->variant('rename');
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, ! $visible ? Outcome::NotFound : ($sharee ? Outcome::Forbidden : Outcome::Allowed))
                    ->variant('reshare');
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, match (true) {
                    ! $visible => Outcome::NotFound,
                    $sharee => Outcome::Dismissed,
                    // Deleting a Team list is for its team admins (#2278).
                    $scope === Scope::OwnGroup => Outcome::Forbidden,
                    default => Outcome::Allowed,
                })->variant('destroy');
            }

            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OwnUser, Outcome::Allowed)->variant('create');
            // Adding a list to a Team is for its team admins (#2278); the membership
            // check answers forbidden for every Team the caller is not in.
            foreach ([Scope::OwnGroup, Scope::OtherGroup, Scope::FormerGroup] as $scope) {
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, Outcome::Forbidden)->variant('create');
            }
            // An existing Team and an unknown slug answer alike, so the refusal reveals nothing.
            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OtherGroup, Outcome::Forbidden)->variant('unknown-group');
            // wgw:groupSlug on update moves the actor's own list into a Team it is not in.
            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OtherGroup, Outcome::Forbidden)->variant('body-target');

            foreach (self::NOTIFICATION_OPS as $op) {
                $cases[] = OwnershipCase::of($op, $actor, Scope::OwnUser, Outcome::Allowed);
            }
        }

        // Group membership is checked per request: leaving `crew` ends the access.
        $cases[] = OwnershipCase::of(self::GET, Actor::Member, Scope::UserToActorGroup, Outcome::NotFound)->variant('left-crew');

        // A foreign accountId is refused before any lookup.
        foreach ([self::GET, self::CHANGES, self::SET, ...self::NOTIFICATION_OPS] as $op) {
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
        if (in_array($case->operation, self::NOTIFICATION_OPS, true)) {
            $this->runNotification($case);

            return;
        }
        if ($case->operation === self::SET && in_array($case->variant, ['create', 'unknown-group'], true)) {
            $this->runCreate($case);

            return;
        }
        if ($case->operation === self::SET && $case->variant === 'body-target') {
            $this->runTransfer($case);

            return;
        }

        $target = $this->seedTarget($case->scope, $case->actor);
        if ($case->variant === 'left-crew') {
            $this->leaveCrew($case->actor);
        }

        match ($case->operation) {
            self::GET => $this->runGet($case, $target),
            self::CHANGES => $this->runChanges($case, $target),
            self::SET => $this->runSet($case, $target),
            default => throw new LogicException('No runner for '.$case->operation),
        };
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runGet(OwnershipCase $case, array $target): void
    {
        $accountId = $case->outcome === Outcome::AccountNotFound ? $target['owner'] : $this->accountIdFor($case->actor);
        $response = $this->jmapAs($case->actor, [
            ['TaskList/get', ['accountId' => $accountId, 'ids' => [$target['actorListId']]], 'c0'],
            ['TaskList/get', ['accountId' => $accountId, 'ids' => null], 'c1'],
        ], self::USING);
        $this->assertJmapGetOutcome($response, $target['actorListId'], $case);
        if ($case->outcome === Outcome::NotFound) {
            $list = $response->json('methodResponses.1.1.list');
            $list = is_array($list) ? $list : [];
            $this->assertIdsAbsent([$target['ownerListId'], $target['actorListId']], array_map('strval', array_column($list, 'id')), $case->key());
            $this->assertNotContains($target['name'], array_column($list, 'name'), $case->key());
        }
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runChanges(OwnershipCase $case, array $target): void
    {
        $response = $this->actorCall($case, 'TaskList/changes', ['sinceState' => '0'], $target['owner']);
        if ($case->outcome === Outcome::AccountNotFound) {
            $this->assertJmapMethodError($response, 'accountNotFound', $case);

            return;
        }

        $args = (array) $response->json('methodResponses.0.1');
        $this->assertSame('TaskList/changes', $response->json('methodResponses.0.0'), $case->key());
        $ids = array_map('strval', array_merge((array) ($args['created'] ?? []), (array) ($args['updated'] ?? [])));
        if ($case->outcome === Outcome::Allowed) {
            $this->assertContains($target['actorListId'], $ids, $case->key());

            return;
        }
        $this->assertIdsAbsent([$target['ownerListId'], $target['actorListId']], $ids, $case->key());
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runSet(OwnershipCase $case, array $target): void
    {
        $id = $target['actorListId'];
        [$operation, $args] = match ($case->variant) {
            'rename', 'foreign-account' => ['update', ['update' => [$id => ['name' => 'renamed by actor']]]],
            'reshare' => ['update', ['update' => [$id => ['shareWith/'.OwnershipPrincipals::DAVE => ['mayReadItems' => true]]]]],
            'destroy' => ['destroy', ['destroy' => [$id], 'onDestroyRemoveTasks' => true]],
            default => throw new LogicException('No TaskList/set variant '.$case->variant),
        };
        $send = fn (): TestResponse => $this->actorCall($case, 'TaskList/set', $args, $target['owner']);

        if ($case->outcome === Outcome::Allowed && $case->variant === 'rename' && in_array($case->scope, self::SHAREE, true)) {
            // A sharee renames only its own copy; the owner's list keeps its name.
            $response = $this->assertUnchanged(fn () => $this->ownerSnapshot($target)['name'], $send, $case->key());
            $this->assertJmapSetOutcome($response, $operation, $id, $case);

            return;
        }
        if ($case->outcome === Outcome::Allowed) {
            $this->assertJmapSetOutcome($send(), $operation, $id, $case);
            if ($case->variant === 'destroy') {
                $this->assertSame(404, $this->ownerSnapshot($target)['status'], $case->key().': list still exists after destroy.');
            }

            return;
        }

        // Denied and dismissed both leave the owner's list and task in place.
        $response = $this->assertUnchanged(fn () => $this->ownerSnapshot($target), $send, $case->key());
        $this->assertJmapSetOutcome($response, $operation, $id, $case);
        if ($case->outcome === Outcome::Dismissed) {
            $names = array_column($this->taskListRows($this->usernameFor($case->actor)), 'name');
            $this->assertNotContains($target['name'], $names, $case->key().': dismissed list still listed for the actor.');
        }
    }

    private function runCreate(OwnershipCase $case): void
    {
        $groupSlug = match ($case->scope) {
            Scope::OwnUser => null,
            Scope::OwnGroup => OwnershipPrincipals::CREW,
            Scope::OtherGroup => OwnershipPrincipals::OUTSIDERS,
            Scope::FormerGroup => OwnershipPrincipals::ALUMNI,
            default => throw new LogicException('No create target for '.$case->scope->value),
        };
        if ($case->scope === Scope::FormerGroup) {
            $this->leaveFormerGroup($case->actor);
        }

        $name = 'jmap list created in '.$case->scope->value;
        $payload = ['name' => $name] + ($groupSlug === null ? [] : ['wgw:groupSlug' => $groupSlug]);
        $response = $this->actorCall($case, 'TaskList/set', ['create' => ['c' => $payload]], '');
        $this->assertJmapSetOutcome($response, 'create', 'c', $case);

        if ($case->variant === 'unknown-group') {
            $unknown = $this->actorCall($case, 'TaskList/set', ['create' => ['c' => ['wgw:groupSlug' => 'no-such-group'] + $payload]], '');
            $this->assertSame(
                $response->json('methodResponses.0.1.notCreated'),
                $unknown->json('methodResponses.0.1.notCreated'),
                $case->key().': existing and unknown Teams differ.',
            );
        }

        if ($case->outcome !== Outcome::Allowed) {
            $witness = $case->scope === Scope::FormerGroup
                ? $this->usernameFor($case->actor === Actor::Admin ? Actor::Member : Actor::Admin)
                : OwnershipPrincipals::CAROL;
            $names = array_column($this->taskListRows($witness), 'name');
            $this->assertNotContains($name, $names, $case->key().': list created in a Team the actor may not add to.');
        }
    }

    private function runTransfer(OwnershipCase $case): void
    {
        $self = $this->usernameFor($case->actor);
        $listId = $this->createList($self, 'own list for transfer', null);

        $response = $this->actorCall($case, 'TaskList/set', ['update' => [$listId => ['wgw:groupSlug' => OwnershipPrincipals::OUTSIDERS]]], '');
        $this->assertJmapSetOutcome($response, 'update', $listId, $case);

        $names = array_column($this->taskListRows(OwnershipPrincipals::CAROL), 'name');
        $this->assertNotContains('own list for transfer', $names, $case->key().': list moved into the other Team.');
        $this->tasksFor($self)->taskList($listId)->assertJsonPath('scope', 'personal');
    }

    private function runNotification(OwnershipCase $case): void
    {
        $method = substr($case->operation, strlen('JMAP '));
        $args = match ($method) {
            'TaskNotification/get' => ['ids' => ['n1']],
            'TaskNotification/changes' => ['sinceState' => '0'],
            'TaskNotification/set' => ['destroy' => ['n1']],
            'TaskNotification/query' => [],
            'TaskNotification/queryChanges' => ['sinceQueryState' => '0'],
            default => throw new LogicException('No runner for '.$method),
        };
        $response = $this->actorCall($case, $method, $args, OwnershipPrincipals::CAROL);
        if ($case->outcome === Outcome::AccountNotFound) {
            $this->assertJmapMethodError($response, 'accountNotFound', $case);

            return;
        }

        $this->assertSame($method, $response->json('methodResponses.0.0'), $case->key());
        $answer = (array) $response->json('methodResponses.0.1');
        match ($method) {
            'TaskNotification/get' => $this->assertSame([[], ['n1']], [$answer['list'], $answer['notFound']], $case->key()),
            'TaskNotification/changes' => $this->assertSame([], $answer['created'], $case->key()),
            'TaskNotification/set' => $this->assertSame('notFound', $answer['notDestroyed']['n1']['type'] ?? null, $case->key()),
            'TaskNotification/query' => $this->assertSame([], $answer['ids'], $case->key()),
            'TaskNotification/queryChanges' => $this->assertSame([], $answer['added'], $case->key()),
        };
    }

    /**
     * The owner's view of the target, for proving a denied write changed nothing.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     * @return array<string, mixed>
     */
    private function ownerSnapshot(array $target): array
    {
        $list = $this->tasksFor($target['owner'])->taskList($target['ownerListId']);
        $task = $this->tasksFor($target['owner'])->task($target['taskId']);

        return [
            'status' => $list->succeeded() ? 200 : 404,
            'name' => $list->json('name'),
            'shareWith' => $list->json('shareWith'),
            'taskStatus' => $task->succeeded() ? 200 : 404,
            'taskTitle' => $task->json('title'),
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     */
    private function actorCall(OwnershipCase $case, string $method, array $args, string $owner): TestResponse
    {
        $accountId = $case->outcome === Outcome::AccountNotFound ? $owner : $this->accountIdFor($case->actor);

        return $this->jmapAs($case->actor, [[$method, ['accountId' => $accountId] + $args, 'c0']], self::USING);
    }
}
