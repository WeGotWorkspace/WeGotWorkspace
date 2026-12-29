<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Models\CollabUpdateLogEntry;
use App\Services\Collab\Log\CollabLogIds;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Tasks\TaskLocator;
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
use Tests\Support\SendsCollabLog;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for the Tasks REST routes that stay next to JMAP Tasks:
 * live text, import and list members (plan chunk-c-tasks; the task and task
 * list rows moved to TasksJmapOwnershipTest and JmapTaskListsOwnershipTest
 * with #3170).
 *
 * Each case seeds only the target its scope needs: one task list holding one
 * task, owned and shared as the scope describes. Sharees address a shared
 * list by their own copy id; invisible scopes use the owner's id, and revoked
 * or dismissed grants reuse the copy id the actor saw before.
 */
final class TasksOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;
    use SeedsTaskListOwnershipTargets;
    use SendsCollabLog;

    /** The REST task routes that stay next to JMAP Tasks (#3170): text, import, list members. */
    private const READ_OPS = [
        'GET /tasks/items/{taskId}/text',
        'GET /tasks/items/{taskId}/text/archive',
    ];

    private const ITEM_WRITE_OPS = [
        'POST /tasks/items/import',
        'PUT /tasks/items/{taskId}/text',
        'POST /tasks/items/{taskId}/text/updates',
    ];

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
        $scopes = array_merge([Scope::OwnUser, Scope::OwnGroup, Scope::OtherUser, Scope::OtherGroup, Scope::FormerGroup], self::grantScopes());

        foreach (Actor::signedIn() as $actor) {
            foreach ($scopes as $scope) {
                $visible = in_array($scope, self::VISIBLE, true);
                $readOnly = in_array($scope, self::READ_ONLY, true);

                foreach (self::READ_OPS as $op) {
                    $cases[] = OwnershipCase::of($op, $actor, $scope, $visible ? Outcome::Allowed : Outcome::NotFound);
                }

                foreach (self::ITEM_WRITE_OPS as $op) {
                    $outcome = ! $visible ? Outcome::NotFound : ($readOnly ? Outcome::Forbidden : Outcome::Allowed);
                    $cases[] = OwnershipCase::of($op, $actor, $scope, $outcome);
                }

                // Only people who can edit the list may see who can be assigned (#2172).
                $cases[] = OwnershipCase::of(
                    'GET /tasks/tasklists/{taskListId}/members',
                    $actor,
                    $scope,
                    ! $visible ? Outcome::NotFound : ($readOnly ? Outcome::Forbidden : Outcome::Allowed),
                );
            }
        }

        foreach (array_merge(self::READ_OPS, self::ITEM_WRITE_OPS, ['GET /tasks/tasklists/{taskListId}/members']) as $op) {
            $cases[] = OwnershipCase::of($op, Actor::Anonymous, Scope::OtherUser, Outcome::Unauthenticated);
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

    /**
     * @return list<Scope>
     */
    private static function grantScopes(): array
    {
        return [
            Scope::UserToActorRead, Scope::UserToActorWrite,
            Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
            Scope::UserToActorGroup, Scope::GrantRevoked, Scope::GrantDismissed,
        ];
    }

    private function runCase(OwnershipCase $case): void
    {
        $target = $this->seedTarget($case->scope, $case->actor);

        match ($case->operation) {
            'GET /tasks/tasklists/{taskListId}/members' => $this->runListMembers($case, $target),
            'POST /tasks/items/import' => $this->runItemImport($case, $target),
            'GET /tasks/items/{taskId}/text' => $this->runTextShow($case, $target),
            'PUT /tasks/items/{taskId}/text' => $this->runTextPut($case, $target),
            'POST /tasks/items/{taskId}/text/updates' => $this->runTextAppend($case, $target),
            'GET /tasks/items/{taskId}/text/archive' => $this->runTextArchive($case, $target),
            default => throw new LogicException('No runner for '.$case->operation),
        };
    }

    // ---- Target seeding -------------------------------------------------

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
            'listStatus' => $list->succeeded() ? 200 : 404,
            'listName' => $list->json('name'),
            'shareWith' => $list->json('shareWith'),
            'taskStatus' => $task->succeeded() ? 200 : 404,
            'taskTitle' => $task->json('title'),
            'itemIds' => $this->taskIdsIn($target['owner'], $target['ownerListId']),
        ];
    }

    // ---- Runners ---------------------------------------------------------

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runListMembers(OwnershipCase $case, array $target): void
    {
        $response = $this->requestAs($case->actor, 'GET', '/tasks/tasklists/'.$target['actorListId'].'/members');
        $this->assertRestOutcome($response, $case);
        if ($case->outcome === Outcome::Allowed) {
            $this->assertIsArray($response->json('list'), $case->key());
        }
    }

    /**
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runItemImport(OwnershipCase $case, array $target): void
    {
        $uid = 'import-'.$case->scope->value.'@example.test';
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ownership-matrix//EN\r\n"
            ."BEGIN:VTODO\r\nUID:{$uid}\r\nSUMMARY:imported by actor\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
        $server = ['CONTENT_TYPE' => 'text/calendar', 'HTTP_ACCEPT' => 'application/json'];
        $token = $this->tokenFor($case->actor);
        if ($token !== null) {
            $server['HTTP_AUTHORIZATION'] = 'Bearer '.$token;
        }
        $send = fn (): TestResponse => $this->call(
            'POST',
            '/api/v1/tasks/items/import?taskListId='.rawurlencode($target['actorListId']),
            [],
            [],
            [],
            $server,
            $ics,
        );

        if ($case->outcome === Outcome::Allowed) {
            $response = $send();
            $this->assertRestOutcome($response, $case);
            $this->assertSame(201, $response->getStatusCode(), $case->key());

            return;
        }
        if ($case->outcome === Outcome::Unauthenticated) {
            $this->assertRestOutcome($send(), $case);

            return;
        }

        $response = $this->assertUnchanged(fn () => $this->ownerSnapshot($target), $send, $case->key());
        $this->assertRestOutcome($response, $case);
    }

    /**
     * The live text of the target task (#2208).
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runTextShow(OwnershipCase $case, array $target): void
    {
        $response = $this->requestAs($case->actor, 'GET', '/tasks/items/'.$target['taskId'].'/text');
        $this->assertRestOutcome($response, $case);
        if ($case->outcome === Outcome::Allowed) {
            $this->assertSame('task '.$case->scope->value, $response->json('title'), $case->key());
        }
    }

    /**
     * A first live-text save naming the owner's current text, the strongest
     * acknowledgement another client could send.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runTextPut(OwnershipCase $case, array $target): void
    {
        $seen = (string) $this->requestAsUsername($target['owner'], 'GET', '/tasks/items/'.$target['taskId'].'/text')
            ->assertOk()->headers->get('ETag');
        $header = (string) json_encode(['documentLen' => 6, 'yjsLen' => 1, 'title' => 'typed by actor']);
        $server = ['CONTENT_TYPE' => 'application/octet-stream', 'HTTP_ACCEPT' => 'application/json', 'HTTP_IF_NONE_MATCH' => '*', 'HTTP_X_WGW_EXTERNAL_WRITE' => $seen];
        $token = $this->tokenFor($case->actor);
        if ($token !== null) {
            $server['HTTP_AUTHORIZATION'] = 'Bearer '.$token;
        }
        $send = fn (): TestResponse => $this->call('PUT', '/api/v1/tasks/items/'.$target['taskId'].'/text', [], [], [], $server, pack('n', strlen($header)).$header."actor!\x01");

        if ($case->outcome === Outcome::Allowed || $case->outcome === Outcome::Unauthenticated) {
            $this->assertRestOutcome($send(), $case);

            return;
        }

        $response = $this->assertUnchanged(fn () => $this->ownerSnapshot($target), $send, $case->key());
        $this->assertRestOutcome($response, $case);
    }

    /**
     * #2446: a log append, with the phase setting on.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runTextAppend(OwnershipCase $case, array $target): void
    {
        config(['wgw.collab.epochs' => true]);
        $send = fn (): TestResponse => $this->sendLog(
            'POST',
            '/api/v1/tasks/items/'.$target['taskId'].'/text/updates',
            self::logFrame(['epoch' => 'e0'], "\x02update"),
            $this->headersFor($case->actor),
        );

        if ($case->outcome === Outcome::Allowed || $case->outcome === Outcome::Unauthenticated) {
            $this->assertRestOutcome($send(), $case);
            $this->assertSame($case->outcome === Outcome::Allowed ? 1 : 0, CollabUpdateLogEntry::query()->count(), $case->key());

            return;
        }

        $response = $this->assertUnchanged(
            fn () => [$this->ownerSnapshot($target), CollabUpdateLogEntry::query()->count()],
            $send,
            $case->key(),
        );
        $this->assertRestOutcome($response, $case);
    }

    /**
     * #2446: the owner's task has an archived epoch `e0`.
     *
     * @param  array{owner: string, name: string, ownerListId: string, actorListId: string, taskId: string}  $target
     */
    private function runTextArchive(OwnershipCase $case, array $target): void
    {
        $located = app(TaskLocator::class)->find($target['owner'], $target['taskId']);
        $this->assertNotNull($located, $case->key());
        preg_match('/^UID:(.+)$/m', (string) $located['object']->calendardata, $uid);
        $documentId = CollabLogIds::task((int) $located['object']->id, trim($uid[1] ?? ''));
        $log = app(CollabUpdateLog::class);
        $log->append($documentId, 'e0', "\x02owner edit", 0);
        $log->compact($documentId, 'e0', 'e0000000000000001', 1, "\x01owner base", sha1('next'), 0);

        $response = $this->requestAs($case->actor, 'GET', '/tasks/items/'.$target['taskId'].'/text/archive?epoch=e0');
        $this->assertRestOutcome($response, $case);
        if ($case->outcome === Outcome::Allowed) {
            $frame = self::readLogFrame((string) $response->getContent());
            $this->assertSame("\x01owner base", $frame['base'], $case->key());
            $this->assertSame(["\x02owner edit"], $frame['entries'], $case->key());
        }
    }
}
