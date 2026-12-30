<?php

declare(strict_types=1);

namespace Tests\Support\Threads;

use App\Models\CalendarInstance;
use App\Models\ThreadIndex;
use Illuminate\Testing\TestResponse;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Tasks\TasksOverJmap;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwInstallFixture;
use Tests\Support\WgwTestDisks;

/**
 * Task threads (#2173): bob owns "Groceries", shared with alice (write) and
 * carol (read); crew = bob, alice, carol. dave sees nothing. CalDAV works,
 * because the install is marked done.
 */
trait TaskThreadFixtures
{
    use TasksOverJmap;
    use TasksTestFixtures;
    use ThreadsOverJmap;

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3';

    private int $ulidCounter = 0;

    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUpTaskThreads(): void
    {
        $installRoot = sys_get_temp_dir().'/wgw-task-threads-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir, 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir, 'admin');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        WgwTestDisks::refresh($dataDir);
        $this->setUpTasksFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        foreach (['alice', 'dave'] as $username) {
            $this->seedInboxTaskListFor($username);
        }
        $this->seedSharedTeam('crew', 'bob', 'alice', 'carol');
        $this->appointTeamAdmin('crew', 'bob');
    }

    /** bob's "Groceries", shared with alice (write) and carol (read). Returns bob's list id. */
    protected function groceries(): string
    {
        $listId = $this->createList('bob', 'Groceries');
        $this->tasksAs('bob')->updateTaskList($listId, ['shareWith' => [
            'alice' => ['mayWriteAll' => true],
            'carol' => ['mayWriteAll' => false],
        ]])->assertSucceeded();

        return $listId;
    }

    protected function createList(string $username, string $name): string
    {
        return (string) $this->tasksAs($username)->createTaskList(['name' => $name])
            ->assertSucceeded()
            ->json('id');
    }

    protected function createTask(string $username, string $listId, string $title): string
    {
        return (string) $this->tasksAs($username)->create(['title' => $title, 'taskListIds' => [$listId => true]])
            ->assertSucceeded()
            ->json('id');
    }

    /** Move a task through the REST API (PUT with another list), as the web app does. */
    protected function moveTask(string $username, string $taskId, string $targetListId, string $title = 'Milk'): TasksJmapResult
    {
        $etag = $this->tasksAs($username)->task($taskId)->assertSucceeded()->json('etag');

        return $this->tasksAs($username)->replace($taskId, ['title' => $title, 'taskListIds' => [$targetListId => true]], (string) $etag);
    }

    /** The list id $username sees for the list named $name. */
    protected function listIdFor(string $username, string $name): string
    {
        foreach ((array) $this->tasksAs($username)->taskLists()->assertSucceeded()->json('list') as $list) {
            if (($list['name'] ?? null) === $name) {
                return (string) $list['id'];
            }
        }
        $this->fail("{$username} does not see {$name}");
    }

    protected function listUriOf(string $username, string $name): string
    {
        return (string) CalendarInstance::query()
            ->where('principaluri', 'principals/'.$username)
            ->where('displayname', $name)
            ->firstOrFail()
            ->uri;
    }

    protected function ulid(): string
    {
        // Crockford base 32 has no I, L, O or U, which a ULID refuses.
        $digits = strtr(strtoupper(base_convert((string) ++$this->ulidCounter, 10, 32)), '0123456789ABCDEFGHIJKLMNOPQRSTUV', '0123456789ABCDEFGHJKMNPQRSTVWXYZ');

        return self::ULID_PREFIX.str_pad($digits, 4, '0', STR_PAD_LEFT);
    }

    /**
     * ThreadEntry/set create on the task's thread; `id` is the creation id (a ULID).
     *
     * @param  array<string, mixed>  $extra
     */
    protected function comment(string $username, string $taskId, string $body, array $extra = []): TasksJmapResult
    {
        return $this->taskThread($username)->post('task', $taskId, ['id' => $extra['id'] ?? $this->ulid(), 'body' => $body, ...$extra]);
    }

    /**
     * @return list<array<string, mixed>>
     */
    protected function entries(string $username, string $taskId): array
    {
        return (array) $this->taskThread($username)->entries('task', $taskId)->assertSucceeded()->json('list');
    }

    /** A thread client for $username, with one token per user. */
    protected function taskThread(string $username): ThreadsJmapClient
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->threadsAs($username, $this->tokens[$username]);
    }

    protected function entryCount(): int
    {
        return ThreadIndex::query()->count();
    }

    protected function dav(string $username, string $method, string $path, string $body = '', array $headers = []): TestResponse
    {
        return $this->call($method, '/calendars/'.$username.'/'.$path, [], [], [], [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':secret'),
            'CONTENT_TYPE' => 'text/calendar',
            'CONTENT_LENGTH' => (string) strlen($body),
            ...$headers,
        ], $body);
    }

    protected function vtodo(string $uid, string $summary): string
    {
        return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VTODO\r\nUID:{$uid}\r\nDTSTAMP:20261118T120000Z\r\nSUMMARY:{$summary}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
    }

    protected function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
