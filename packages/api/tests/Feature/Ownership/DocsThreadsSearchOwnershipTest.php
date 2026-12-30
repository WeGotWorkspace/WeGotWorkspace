<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Jmap\FileNodes\FileNodeReindexer;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Search\SearchIndexerService;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\File;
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
use Tests\Support\Tasks\TasksJmapClient;
use Tests\Support\Tasks\TasksJmapResult;
use Tests\Support\Threads\ThreadsJmapClient;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDisks;

/**
 * Ownership matrix for Docs threads and unified search (plan chunk-g-drive,
 * threads and search half).
 *
 * Threads hang off a Docs file and are authorized by the drive rights on its
 * path. Each thread case seeds one Doc with one thread, owned and shared as
 * the scope describes. Drive share levels map onto the grant scopes:
 * `*-read` is `view` (variant `comment` for the comment level), `*-write` and
 * `user-to-actor-group` are `edit` (variant `full` for the full level). Drive
 * member grants have no sharee-side dismissal, so `grant-dismissed` does not
 * apply. Threads go over JMAP since #3224: a ThreadEntry/set row names its write
 * in the variant (`create`, `reply`, `react`, `resolve`), then the level.
 *
 * Search cases seed one object of every searchable source in the scope
 * through the real APIs, then run the same reindex an admin search job runs,
 * because chat messages and thread journals are only indexed by it.
 */
final class DocsThreadsSearchOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;

    private const QUERY = 'JMAP ThreadEntry/query';

    private const QUERY_CHANGES = 'JMAP ThreadEntry/queryChanges';

    private const GET = 'JMAP ThreadEntry/get';

    private const CHANGES = 'JMAP ThreadEntry/changes';

    private const SET = 'JMAP ThreadEntry/set';

    private const THREAD_READ_OPS = [self::QUERY, self::QUERY_CHANGES, self::GET, self::CHANGES];

    /** ThreadEntry/set writes a commenter may make: a new thread, a reply, a reaction. */
    private const COMMENT_WRITES = ['create', 'reply', 'react'];

    private const SEARCH = 'GET /search/results';

    private const SEARCH_CONTENT = 'GET /search/results/{resultId}/content';

    private const ULID_PREFIX = '01J6Y6M0R2V9GKJ4W1T8Q3';

    private const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

    private const VISIBLE = [
        Scope::OwnUser, Scope::OwnGroup,
        Scope::UserToActorRead, Scope::UserToActorWrite,
        Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite,
        Scope::UserToActorGroup,
    ];

    /**
     * No share puts another person's item in search: shared collections are
     * calendar objects, which are not indexed (#3035), and Drive and address
     * book shares never were (SearchAccessEndsTest).
     */
    private const SEARCH_SCOPES = [Scope::OwnUser, Scope::OwnGroup, Scope::OtherUser, Scope::OtherGroup, Scope::FormerGroup];

    /** Sources kept in search. */
    private const SEARCHABLE_SOURCES = ['contact', 'file'];

    /** Calendar objects: seeded for every scope, and never found (#3035). */
    private const UNSEARCHABLE_SOURCES = ['chat', 'event', 'note', 'task', 'thread'];

    private const ALL_SOURCES = [...self::UNSEARCHABLE_SOURCES, ...self::SEARCHABLE_SOURCES];

    private string $dataDir = '';

    private int $ulidCounter = 0;

    protected function setUp(): void
    {
        parent::setUp();

        $this->dataDir = storage_path('framework/testing/wgw-ownership-threads-'.uniqid('', true));
        foreach ([OwnershipPrincipals::MEMBER, OwnershipPrincipals::ADMIN, OwnershipPrincipals::CAROL, OwnershipPrincipals::DAVE] as $username) {
            File::ensureDirectoryExists($this->dataDir.'/files/users/'.$username);
        }
        foreach (array_keys(OwnershipPrincipals::memberships()) as $slug) {
            File::ensureDirectoryExists($this->dataDir.'/files/groups/'.$slug);
        }
        WgwTestDisks::refresh($this->dataDir);

        $this->seedOwnershipWorld();
        $this->setAppSettings([
            WgwSettings::FILES_ENABLED => true,
            WgwSettings::CALENDAR_ENABLED => true,
            WgwSettings::CONTACTS_ENABLED => true,
            WgwSettings::TASKS_ENABLED => true,
            WgwSettings::NOTES_ENABLED => true,
        ]);
    }

    protected function tearDown(): void
    {
        if ($this->dataDir !== '' && File::isDirectory($this->dataDir)) {
            File::deleteDirectory($this->dataDir);
        }

        parent::tearDown();
    }

    public static function ownershipCases(): array
    {
        $cases = [];
        $threadScopes = [
            [Scope::OwnUser, null], [Scope::OwnGroup, null],
            [Scope::OtherUser, null], [Scope::OtherGroup, null], [Scope::FormerGroup, null],
            [Scope::UserToActorRead, null], [Scope::UserToActorRead, 'comment'],
            [Scope::UserToActorWrite, null], [Scope::UserToActorWrite, 'full'],
            [Scope::GroupToNonmemberRead, null], [Scope::GroupToNonmemberWrite, null],
            [Scope::UserToActorGroup, null], [Scope::GrantRevoked, null],
        ];

        foreach (Actor::signedIn() as $actor) {
            foreach ($threadScopes as [$scope, $level]) {
                $visible = in_array($scope, self::VISIBLE, true);
                $access = self::accessFor($scope, $level);
                // Drive rights have no admin case, so the extra levels run
                // as member only. `full` differs from `edit` only on PATCH.
                if ($level !== null && $actor === Actor::Admin) {
                    continue;
                }
                $patch = ! $visible ? Outcome::NotFound : (in_array($access, ['view', 'comment'], true) ? Outcome::Forbidden : Outcome::Allowed);
                if ($level === 'full') {
                    $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $patch)->variant('resolve-'.$level);

                    continue;
                }

                foreach (self::THREAD_READ_OPS as $op) {
                    $cases[] = self::withVariant(OwnershipCase::of($op, $actor, $scope, $visible ? Outcome::Allowed : Outcome::NotFound), $level);
                }
                foreach (self::COMMENT_WRITES as $write) {
                    $outcome = ! $visible ? Outcome::NotFound : ($access === 'view' ? Outcome::Forbidden : Outcome::Allowed);
                    $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $outcome)->variant($level === null ? $write : $write.'-'.$level);
                }

                // Resolving someone else's thread needs edit rights on the Doc.
                $cases[] = OwnershipCase::of(self::SET, $actor, $scope, $patch)->variant($level === null ? 'resolve' : 'resolve-'.$level);
            }

            // A commenter may resolve the thread it started.
            if ($actor === Actor::Member) {
                $cases[] = OwnershipCase::of(self::SET, $actor, Scope::UserToActorRead, Outcome::Allowed)->variant('resolve-comment-own-thread');
            }

            // The actor may edit one Doc of the owner; the thread lives on
            // another Doc of the same owner that is not shared.
            foreach (['reply', 'react', 'resolve'] as $write) {
                $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OtherUser, Outcome::NotFound)->variant($write.'-via-shared-doc');
            }
            $cases[] = OwnershipCase::of(self::SET, $actor, Scope::OtherUser, Outcome::NotFound)->variant('resolve-change-id-via-shared-doc');

            // Group membership is checked per request: leaving `crew` ends the access.
            if ($actor === Actor::Member) {
                $cases[] = OwnershipCase::of(self::QUERY, $actor, Scope::UserToActorGroup, Outcome::NotFound)->variant('left-crew');
            }

            foreach (self::SEARCH_SCOPES as $scope) {
                $allowed = in_array($scope, [Scope::OwnUser, Scope::OwnGroup], true);
                $cases[] = OwnershipCase::of(self::SEARCH, $actor, $scope, $allowed ? Outcome::Allowed : Outcome::NotFound);
                $cases[] = OwnershipCase::of(self::SEARCH_CONTENT, $actor, $scope, $allowed ? Outcome::Allowed : Outcome::NotFound);
            }
            foreach (['malformed-key', 'file-source'] as $variant) {
                $cases[] = OwnershipCase::of(self::SEARCH_CONTENT, $actor, Scope::OtherUser, Outcome::NotFound)->variant($variant);
            }
            // Neither a decodable result id nor the query parameters.
            $cases[] = OwnershipCase::of(self::SEARCH_CONTENT, $actor, Scope::OtherUser, Outcome::Rejected)->variant('undecodable');
        }

        foreach ([...self::THREAD_READ_OPS, self::SET, self::SEARCH, self::SEARCH_CONTENT] as $op) {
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

    private static function withVariant(OwnershipCase $case, ?string $variant): OwnershipCase
    {
        return $variant === null ? $case : $case->variant($variant);
    }

    /**
     * The drive access level the actor holds on the Doc.
     */
    private static function accessFor(Scope $scope, ?string $level): ?string
    {
        return match ($scope) {
            Scope::OwnUser, Scope::OwnGroup => 'full',
            Scope::UserToActorRead, Scope::GroupToNonmemberRead => $level ?? 'view',
            Scope::UserToActorWrite, Scope::GroupToNonmemberWrite, Scope::UserToActorGroup => $level ?? 'edit',
            Scope::GrantRevoked => 'edit',
            default => null,
        };
    }

    private function runCase(OwnershipCase $case): void
    {
        if ($case->actor === Actor::Anonymous) {
            $this->runAnonymous($case);

            return;
        }

        match ($case->operation) {
            self::SEARCH => $this->runSearch($case),
            self::SEARCH_CONTENT => $this->runSearchContent($case),
            default => $this->runThreadCase($case),
        };
    }

    private function runAnonymous(OwnershipCase $case): void
    {
        if (in_array($case->operation, [...self::THREAD_READ_OPS, self::SET], true)) {
            $method = substr($case->operation, strlen('JMAP '));
            $this->assertRestOutcome($this->jmapAs(Actor::Anonymous, [[$method, ['accountId' => OwnershipPrincipals::CAROL], 'c0']], [JmapCapabilities::CORE, JmapCapabilities::THREADS]), $case);

            return;
        }
        $uri = match ($case->operation) {
            self::SEARCH => '/search/results?q=anything',
            self::SEARCH_CONTENT => '/search/results/'.$this->resultIdFor('caldav', 'carol|default|x.ics').'/content',
            default => throw new LogicException('No anonymous request for '.$case->operation),
        };

        $this->assertRestOutcome($this->requestAs(Actor::Anonymous, 'GET', $uri), $case);
    }

    // ---- Threads: target seeding ------------------------------------------

    /**
     * The ThreadEntry/set write a SET case runs (`create`, `reply`, `react`, `resolve`),
     * or null for a read.
     */
    private static function writeOf(OwnershipCase $case): ?string
    {
        return $case->operation === self::SET ? explode('-', (string) $case->variant, 2)[0] : null;
    }

    /**
     * The rest of the variant: a share level (`comment`, `full`), `left-crew`, or a
     * special target (`comment-own-thread`, `via-shared-doc`, `change-id-via-shared-doc`).
     */
    private static function extraOf(OwnershipCase $case): ?string
    {
        return $case->operation === self::SET ? (explode('-', (string) $case->variant, 2)[1] ?? null) : $case->variant;
    }

    /**
     * @return array{owner: string, path: string, threadId: string, body: string, since: string, accountSince: string}
     */
    private function seedThreadTarget(OwnershipCase $case): array
    {
        $actor = $case->actor;
        $self = $this->usernameFor($actor);
        $carol = OwnershipPrincipals::CAROL;
        $otherActor = $this->usernameFor($actor === Actor::Admin ? Actor::Member : Actor::Admin);
        $name = 'doc-'.$case->scope->value.'.md';
        $extra = self::extraOf($case);

        [$owner, $root] = match ($case->scope) {
            Scope::OwnUser => [$self, '/users/'.$self],
            Scope::OwnGroup => [OwnershipPrincipals::DAVE, '/groups/'.OwnershipPrincipals::CREW],
            Scope::OtherGroup, Scope::GroupToNonmemberRead, Scope::GroupToNonmemberWrite => [$carol, '/groups/'.OwnershipPrincipals::OUTSIDERS],
            Scope::FormerGroup => [$otherActor, '/groups/'.OwnershipPrincipals::ALUMNI],
            // Epic #1915: a Team share needs an owner in that Team; dave is in crew.
            Scope::UserToActorGroup => [OwnershipPrincipals::DAVE, '/users/'.OwnershipPrincipals::DAVE],
            default => [$carol, '/users/'.$carol],
        };
        $path = $root.'/'.$name;
        $this->putDoc($path);

        // On the actor's own Doc a commenter starts the thread, so resolving
        // it is a non-author write too.
        $author = $owner;
        if ($case->scope === Scope::OwnUser && self::writeOf($case) === 'resolve') {
            $this->shareDoc($owner, $path, $carol, 'comment');
            $author = $carol;
        }

        $access = self::accessFor($case->scope, match ($extra) {
            'comment-own-thread' => 'comment',
            'left-crew' => null,
            default => $extra,
        });
        $shareId = null;
        switch ($case->scope) {
            case Scope::UserToActorRead:
            case Scope::UserToActorWrite:
            case Scope::GroupToNonmemberRead:
            case Scope::GroupToNonmemberWrite:
            case Scope::GrantRevoked:
                $shareId = $this->shareDoc($owner, $path, $self, (string) $access);
                break;
            case Scope::UserToActorGroup:
                $this->shareDoc($owner, $path, 'groups/'.OwnershipPrincipals::CREW, (string) $access);
                break;
            default:
                break;
        }

        $since = (string) $this->threadsAsUsername($owner)->thread(ThreadsJmapClient::FILE, $path)->assertSucceeded()->json('state');
        $accountSince = $this->threadsFor($actor)->state();
        $body = $extra === 'comment-own-thread' ? 'from the commenter' : 'thread on '.$case->scope->value;
        $threadId = $this->createThread($extra === 'comment-own-thread' ? $self : $author, $path, $body);

        if ($case->scope === Scope::GrantRevoked && $shareId !== null) {
            $this->requestAsUsername($owner, 'DELETE', '/files/shares/'.$shareId)->assertSuccessful();
        }
        if ($case->scope === Scope::FormerGroup) {
            $this->leaveFormerGroup($actor);
        }

        return ['owner' => $owner, 'path' => $path, 'threadId' => $threadId, 'body' => $body, 'since' => $since, 'accountSince' => $accountSince];
    }

    /**
     * Places a Docs file on disk, as the Docs fixtures do. Thread access is
     * decided on the path alone.
     */
    private function putDoc(string $path): void
    {
        File::ensureDirectoryExists(dirname($this->dataDir.'/files'.$path));
        File::put($this->dataDir.'/files'.$path, "# Doc\n\nBody\n");
    }

    private function shareDoc(string $owner, string $path, string $grantee, string $access): string
    {
        return (string) $this->requestAsUsername($owner, 'POST', '/files/shares', [
            'path' => $path,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [$grantee => ['access' => $access]],
        ])->assertCreated()->json('data.id');
    }

    private function createThread(string $author, string $path, string $body, ?string $changeId = null): string
    {
        $id = $this->nextUlid();
        $payload = ['id' => $id, 'kind' => $changeId === null ? 'comment' : 'suggestion', 'body' => $body, 'anchorText' => 'Doc'];
        if ($changeId !== null) {
            $payload['changeId'] = $changeId;
        }
        $this->threadsAsUsername($author)->post(ThreadsJmapClient::FILE, $path, $payload)->assertSucceeded()->assertJsonPath('id', $id);

        return $id;
    }

    private function nextUlid(): string
    {
        $n = $this->ulidCounter++;

        return self::ULID_PREFIX
            .self::ULID_ALPHABET[intdiv($n, 1024) % 32]
            .self::ULID_ALPHABET[intdiv($n, 32) % 32]
            .self::ULID_ALPHABET[$n % 32]
            .'A';
    }

    private function threadsFor(Actor $actor): ThreadsJmapClient
    {
        return new ThreadsJmapClient($this->accountIdFor($actor), fn (array $body): TestResponse => $this->requestAs($actor, 'POST', '/jmap', $body));
    }

    private function threadsAsUsername(string $username): ThreadsJmapClient
    {
        return new ThreadsJmapClient($username, fn (array $body): TestResponse => $this->requestAsUsername($username, 'POST', '/jmap', $body));
    }

    /**
     * The owner's view of the threads on a Doc, for proving a denied write
     * changed nothing.
     *
     * @return list<array<string, mixed>>
     */
    private function threadSnapshot(string $owner, string $path): array
    {
        $out = [];
        foreach ($this->ownerThreads($owner, $path) as $thread) {
            $out[] = [
                'id' => $thread['id'] ?? null,
                'resolved' => $thread['resolved'] ?? null,
                'archived' => $thread['archived'] ?? null,
                'messages' => array_column(is_array($thread['messages'] ?? null) ? $thread['messages'] : [], 'id'),
                'reactions' => $thread['reactions'] ?? null,
            ];
        }

        return $out;
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function ownerThreads(string $owner, string $path): array
    {
        $rows = $this->threadsAsUsername($owner)->docThreads($path)->assertSucceeded()->json('list');

        return is_array($rows) ? array_values($rows) : [];
    }

    /**
     * @return array<string, mixed>|null
     */
    private function ownerThread(string $owner, string $path, string $threadId): ?array
    {
        foreach ($this->ownerThreads($owner, $path) as $thread) {
            if (($thread['id'] ?? null) === $threadId) {
                return $thread;
            }
        }

        return null;
    }

    /**
     * @param  array<mixed>  $reactions
     * @return list<string>
     */
    private function reactionUsers(array $reactions): array
    {
        $users = [];
        foreach ($reactions as $reaction) {
            foreach ((array) ($reaction['userIds'] ?? []) as $user) {
                $users[] = (string) $user;
            }
        }

        return $users;
    }

    // ---- Threads: runners -------------------------------------------------

    private function runThreadCase(OwnershipCase $case): void
    {
        if (in_array(self::extraOf($case), ['via-shared-doc', 'change-id-via-shared-doc'], true)) {
            $this->runViaSharedDoc($case);

            return;
        }

        $target = $this->seedThreadTarget($case);
        if ($case->variant === 'left-crew') {
            $this->runLeftCrew($case, $target);

            return;
        }

        if ($case->operation === self::SET) {
            $this->runThreadWrite($case, $target);

            return;
        }
        $this->runThreadRead($case, $target);
    }

    /**
     * @param  array{owner: string, path: string, threadId: string, body: string, since: string, accountSince: string}  $target
     */
    private function runLeftCrew(OwnershipCase $case, array $target): void
    {
        $actor = $this->threadsFor($case->actor);
        $listed = fn (TasksJmapResult $result): array => array_column((array) ($result->succeeded() ? $result->json('list') : []), 'id');
        $this->assertContains($target['threadId'], $listed($actor->thread(ThreadsJmapClient::FILE, $target['path'])), $case->key());

        $this->assertUnchanged(fn () => $this->threadSnapshot($target['owner'], $target['path']), fn () => $this->leaveCrew($case->actor), $case->key());

        // Same token as before leaving.
        $result = $actor->thread(ThreadsJmapClient::FILE, $target['path']);
        $this->assertIdsAbsent([$target['threadId']], $listed($result), $case->key());
        $this->assertNoThreadContent($result, $target, $case);
        $result->assertSetError('forbidden');
        $this->assertContains($target['threadId'], $listed($this->threadsAsUsername(OwnershipPrincipals::DAVE)->thread(ThreadsJmapClient::FILE, $target['path'])), $case->key().': dave lost access.');
    }

    /**
     * A query or queryChanges of the Doc's thread is the method error `forbidden` when the
     * Doc is not readable; a get answers the id in `notFound`; ThreadEntry/changes leaves it out.
     *
     * @param  array{owner: string, path: string, threadId: string, body: string, since: string, accountSince: string}  $target
     */
    private function runThreadRead(OwnershipCase $case, array $target): void
    {
        $actor = $this->threadsFor($case->actor);
        [$result, $ids] = match ($case->operation) {
            self::QUERY => [$r = $actor->thread(ThreadsJmapClient::FILE, $target['path']), $r->succeeded() ? array_column((array) $r->json('list'), 'id') : []],
            self::QUERY_CHANGES => [$r = $actor->changes(ThreadsJmapClient::FILE, $target['path'], $target['since']), $r->succeeded() ? (array) $r->json('changed') : []],
            self::GET => [$r = $actor->getAnswer([$target['threadId']]), array_column((array) ($r->succeeded() ? $r->json('list') : []), 'id')],
            self::CHANGES => [$r = $actor->accountChanges($target['accountSince'])->assertSucceeded(), [...(array) $r->json('created'), ...(array) $r->json('updated')]],
            default => throw new LogicException('No thread runner for '.$case->operation),
        };
        if ($case->outcome === Outcome::Allowed) {
            $result->assertSucceeded();
            $this->assertContains($target['threadId'], $ids, $case->key());

            return;
        }

        $this->assertIdsAbsent([$target['threadId']], array_map('strval', $ids), $case->key());
        $this->assertNoThreadContent($result, $target, $case);
        match ($case->operation) {
            self::QUERY, self::QUERY_CHANGES => $result->assertSetError('forbidden'),
            self::GET => $this->assertContains($target['threadId'], (array) $result->json('notFound'), $case->key()),
            default => null,
        };
    }

    /**
     * @param  array{owner: string, path: string, threadId: string, body: string, since: string, accountSince: string}  $target
     */
    private function runThreadWrite(OwnershipCase $case, array $target): void
    {
        $actor = $this->threadsFor($case->actor);
        $newId = $this->nextUlid();
        $write = self::writeOf($case);
        $send = fn (): TasksJmapResult => match ($write) {
            'create' => $actor->post(ThreadsJmapClient::FILE, $target['path'], ['id' => $newId, 'kind' => 'comment', 'body' => 'by actor', 'anchorText' => 'Doc']),
            'reply' => $actor->post(ThreadsJmapClient::FILE, $target['path'], ['id' => $newId, 'parentId' => $target['threadId'], 'body' => 'reply by actor']),
            'react' => $actor->react($target['threadId'], "\u{1F44D}"),
            'resolve' => $actor->set(['update' => [$target['threadId'] => ['resolved' => true]]], 'updated', $target['threadId']),
            default => throw new LogicException('No ThreadEntry/set write '.$write),
        };

        if ($case->outcome !== Outcome::Allowed) {
            $result = $this->assertUnchanged(fn () => $this->threadSnapshot($target['owner'], $target['path']), $send, $case->key());
            $this->assertNoThreadContent($result, $target, $case);
            $result->assertSetError($case->outcome === Outcome::Forbidden ? 'forbidden' : 'notFound');

            return;
        }

        $send()->assertSucceeded();
        $self = $this->usernameFor($case->actor);
        match ($write) {
            'create' => $this->assertNotNull($this->ownerThread($target['owner'], $target['path'], $newId), $case->key().': thread missing for the owner.'),
            'reply' => $this->assertContains(
                $newId,
                array_column((array) ($this->ownerThread($target['owner'], $target['path'], $target['threadId'])['messages'] ?? []), 'id'),
                $case->key().': reply missing for the owner.',
            ),
            'react' => $this->assertContains(
                $self,
                $this->reactionUsers((array) ($this->ownerThread($target['owner'], $target['path'], $target['threadId'])['reactions'] ?? [])),
                $case->key().': reaction missing for the owner.',
            ),
            default => $this->assertTrue(
                (bool) ($this->ownerThread($target['owner'], $target['path'], $target['threadId'])['resolved'] ?? false),
                $case->key().': thread not resolved for the owner.',
            ),
        };
    }

    /**
     * A refused thread request carries none of the target thread's content.
     *
     * @param  array{owner: string, path: string, threadId: string, body: string, since: string, accountSince: string}  $target
     */
    private function assertNoThreadContent(TasksJmapResult $result, array $target, OwnershipCase $case): void
    {
        $this->assertStringNotContainsString($target['body'], (string) json_encode($result->jmap()), $case->key().': thread body in the response.');
    }

    /**
     * The actor may edit carol's Doc A. Carol's thread sits on Doc B, which is not
     * shared. A reply names A as its subject and B's thread as its parent; a reaction
     * or resolve names B's thread; a resolve by `changeId` names a thread on A and
     * the change id of B's suggestion.
     */
    private function runViaSharedDoc(OwnershipCase $case): void
    {
        $carol = OwnershipPrincipals::CAROL;
        $self = $this->usernameFor($case->actor);
        $sharedPath = '/users/'.$carol.'/shared-doc.md';
        $privatePath = '/users/'.$carol.'/private-doc.md';
        $this->putDoc($sharedPath);
        $this->putDoc($privatePath);
        $this->shareDoc($carol, $sharedPath, $self, 'edit');
        $changeId = self::extraOf($case) === 'change-id-via-shared-doc' ? 'change-private' : null;
        $threadId = $this->createThread($carol, $privatePath, 'private thread', $changeId);
        $actor = $this->threadsFor($case->actor);

        $send = match (self::writeOf($case)) {
            'reply' => fn (): TasksJmapResult => $actor->post(ThreadsJmapClient::FILE, $sharedPath, ['id' => $this->nextUlid(), 'parentId' => $threadId, 'body' => 'reply by actor']),
            'react' => fn (): TasksJmapResult => $actor->react($threadId, "\u{1F44D}"),
            'resolve' => $changeId === null
                ? fn (): TasksJmapResult => $actor->set(['update' => [$threadId => ['resolved' => true]]], 'updated', $threadId)
                : fn (): TasksJmapResult => $actor->set(['update' => [$sharedThread = $this->createThread($carol, $sharedPath, 'shared thread') => ['changeId' => $changeId, 'resolved' => true]]], 'updated', $sharedThread),
            default => throw new LogicException('No via-shared-doc runner for '.$case->variant),
        };

        $result = $this->assertUnchanged(fn () => $this->threadSnapshot($carol, $privatePath), $send, $case->key());
        $result->assertSetError('notFound');
    }

    // ---- Search: seeding --------------------------------------------------

    /**
     * Seeds one object of every source for the scope's owner. The owner's
     * search finds the contact and the file only.
     *
     * @return array{owner: string, marker: string}
     */
    private function seedSearchScope(OwnershipCase $case): array
    {
        $actor = $case->actor;
        $self = $this->usernameFor($actor);
        $otherActor = $this->usernameFor($actor === Actor::Admin ? Actor::Member : Actor::Admin);
        $marker = 'zq'.str_replace('-', '', $case->scope->value).($actor === Actor::Admin ? 'adm' : 'mem');

        [$owner, $group] = match ($case->scope) {
            Scope::OwnUser => [$self, null],
            Scope::OwnGroup => [OwnershipPrincipals::DAVE, OwnershipPrincipals::CREW],
            Scope::OtherGroup => [OwnershipPrincipals::CAROL, OwnershipPrincipals::OUTSIDERS],
            Scope::FormerGroup => [$otherActor, OwnershipPrincipals::ALUMNI],
            default => [OwnershipPrincipals::CAROL, null],
        };

        foreach (self::ALL_SOURCES as $source) {
            $this->seedSource($source, $owner, $group, $marker);
        }

        $this->reindex();

        if ($case->scope === Scope::FormerGroup) {
            $this->leaveFormerGroup($actor);
        }

        return ['owner' => $owner, 'marker' => $marker];
    }

    /**
     * Creates one object of a source as its owner.
     */
    private function seedSource(string $source, string $owner, ?string $group, string $marker): void
    {
        $groupPayload = $group === null ? [] : ['groupSlug' => $group];

        switch ($source) {
            case 'note':
                $notebookId = (string) $this->requestAsUsername($owner, 'POST', '/notes/notebooks', ['name' => $marker.' notebook'] + $groupPayload)
                    ->assertCreated()->json('id');
                $this->requestAsUsername($owner, 'POST', '/notes/items', [
                    'notebookId' => $notebookId, 'title' => $marker.' note', 'body' => $marker.' note body',
                ])->assertCreated();

                return;
            case 'task':
                $tasks = new TasksJmapClient($owner, fn (array $body): TestResponse => $this->requestAsUsername($owner, 'POST', '/jmap', $body));
                $listId = (string) $tasks->createTaskList(['name' => $marker.' list'] + $groupPayload)
                    ->assertSucceeded()->json('id');
                $tasks->create([
                    'taskListIds' => [$listId => true], 'title' => $marker.' task',
                ])->assertSucceeded();

                return;
            case 'event':
                $this->seedEvent($owner, $groupPayload, $marker);

                return;
            case 'contact':
                $this->seedContact($owner, $group, $marker);

                return;
            case 'chat':
                $channelId = (string) $this->requestAsUsername($owner, 'POST', '/chat/channels', [
                    'name' => $marker.' channel', 'kind' => 'channel',
                ] + $groupPayload)->assertCreated()->json('id');
                $this->requestAsUsername($owner, 'POST', '/chat/channels/'.$channelId.'/messages', [
                    'id' => $this->nextUlid(), 'body' => $marker.' chat message',
                ])->assertCreated();

                return;
            case 'file':
                $this->createDriveFile($owner, $group, $marker.'-file.md', '# '.$marker." file\n");

                return;
            case 'thread':
                $root = $group === null ? '/users/'.$owner : '/groups/'.$group;
                $path = $root.'/'.$marker.'-doc.md';
                $this->putDoc($path);
                $this->createThread($owner, $path, $marker.' thread comment');

                return;
            default:
                throw new LogicException('Unknown source '.$source);
        }
    }

    /**
     * @param  array<string, string>  $groupPayload
     */
    private function seedEvent(string $owner, array $groupPayload, string $marker): void
    {
        $calendarId = (string) $this->ownerJmap($owner, JmapCapabilities::CALENDARS, [
            ['Calendar/set', ['accountId' => $owner, 'create' => ['c' => ['name' => $marker.' calendar'] + $groupPayload]], 'c0'],
        ])->json('methodResponses.0.1.created.c.id');
        $this->assertNotSame('', $calendarId, 'calendar not created for '.$owner);

        $created = $this->ownerJmap($owner, JmapCapabilities::CALENDARS, [
            ['CalendarEvent/set', ['accountId' => $owner, 'create' => ['e' => [
                'calendarIds' => [$calendarId => true],
                'title' => $marker.' event',
                'start' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 14:00 UTC')),
                'end' => gmdate('Y-m-d\TH:i:s\Z', strtotime('+2 days 15:00 UTC')),
            ]]], 'c0'],
        ])->json('methodResponses.0.1.created.e.id');
        $this->assertIsString($created, 'event not created for '.$owner);
    }

    private function seedContact(string $owner, ?string $group, string $marker): void
    {
        $provisioner = app(AddressBookProvisioner::class);
        if ($group === null) {
            $provisioner->ensureForPrincipal('principals/'.$owner, ucfirst($owner));
            $bookId = 'default';
        } else {
            $provisioner->ensureForGroupPrincipal(OwnershipPrincipals::groupUri($group), ucfirst($group));
            $bookId = 'group-'.$group;
        }

        $created = $this->ownerJmap($owner, JmapCapabilities::CONTACTS, [
            ['ContactCard/set', ['accountId' => $owner, 'create' => ['k' => [
                'addressBookIds' => [$bookId => true],
                'name' => ['full' => $marker.' contact'],
            ]]], 'c0'],
        ])->json('methodResponses.0.1.created.k.id');
        $this->assertIsString($created, 'contact not created for '.$owner.' in '.$bookId);
    }

    private function createDriveFile(string $owner, ?string $group, string $name, string $contents): void
    {
        $homeName = $group ?? $owner;
        $nodes = $this->ownerJmap($owner, JmapCapabilities::FILENODE, [
            ['FileNode/get', ['accountId' => $owner, 'ids' => null], 'c0'],
        ])->json('methodResponses.0.1.list');
        $homeId = null;
        foreach (is_array($nodes) ? $nodes : [] as $node) {
            if (($node['parentId'] ?? null) === null && strcasecmp((string) ($node['name'] ?? ''), $homeName) === 0) {
                $homeId = $node['id'];
                break;
            }
        }
        $this->assertNotNull($homeId, 'no drive home '.$homeName.' for '.$owner.': '.json_encode($nodes));

        $blobId = (string) $this->call(
            'POST',
            '/api/v1/jmap/upload/'.$owner,
            server: $this->transformHeadersToServerVars([
                'Authorization' => 'Bearer '.$this->bearerFor($owner),
                'Content-Type' => 'text/markdown',
            ]),
            content: $contents,
        )->assertSuccessful()->json('blobId');

        $this->ownerJmap($owner, JmapCapabilities::FILENODE, [
            ['FileNode/set', ['accountId' => $owner, 'create' => [
                'f' => ['parentId' => $homeId, 'name' => $name, 'blobId' => $blobId],
            ]], 'c0'],
        ])->assertJsonPath('methodResponses.0.1.created.f.name', $name);
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     */
    private function ownerJmap(string $owner, string $capability, array $methodCalls): TestResponse
    {
        return $this->requestAsUsername($owner, 'POST', '/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $methodCalls,
        ])->assertOk();
    }

    private function bearerFor(string $username): string
    {
        return match ($username) {
            OwnershipPrincipals::MEMBER => (string) $this->tokenFor(Actor::Member),
            OwnershipPrincipals::ADMIN => (string) $this->tokenFor(Actor::Admin),
            default => $this->mintUserToken($username, 'user'),
        };
    }

    /**
     * The reindex an admin search job runs.
     */
    private function reindex(): void
    {
        app(FileNodeReindexer::class)->reindexAll();
        app(SearchIndexerService::class)->reindexAllFromFileNodes();
    }

    private function search(string $username, string $marker): TestResponse
    {
        return $this->requestAsUsername($username, 'GET', '/search/results?'.http_build_query(['q' => $marker, 'limit' => 100]))->assertOk();
    }

    /**
     * @return list<array{0: string, 1: string}> [sourceType, sourceKey]
     */
    private function resultKeys(TestResponse $response): array
    {
        $keys = [];
        foreach ((array) $response->json('data.results') as $row) {
            $keys[] = [(string) ($row['sourceType'] ?? ''), (string) ($row['sourceKey'] ?? '')];
        }

        return $keys;
    }

    /**
     * Which seeded sources a search response contains, by the marker in the
     * title or snippet.
     *
     * @return list<string>
     */
    private function sourcesFound(TestResponse $response, string $marker): array
    {
        $found = [];
        foreach ((array) $response->json('data.results') as $row) {
            $text = strtolower(((string) ($row['title'] ?? '')).' '.((string) ($row['snippet'] ?? '')));
            if (! str_contains($text, $marker)) {
                continue;
            }
            foreach (self::ALL_SOURCES as $source) {
                if (str_contains($text, $marker.' '.$source) || str_contains($text, $marker.'-'.$source)) {
                    $found[$source] = $source;
                }
            }
        }
        ksort($found);

        return array_values($found);
    }

    /**
     * @param  list<string>  $values
     * @return list<string>
     */
    private function sorted(array $values): array
    {
        sort($values);

        return $values;
    }

    private function resultIdFor(string $sourceType, string $sourceKey): string
    {
        return rtrim(strtr(base64_encode((string) json_encode(['source_type' => $sourceType, 'source_key' => $sourceKey])), '+/', '-_'), '=');
    }

    // ---- Search: runners --------------------------------------------------

    private function runSearch(OwnershipCase $case): void
    {
        $target = $this->seedSearchScope($case);
        $expected = $this->sorted(self::SEARCHABLE_SOURCES);

        $self = $this->usernameFor($case->actor);
        // Search answers 200 for every scope; denied scopes are absent.
        $response = $this->search($self, $target['marker']);
        $found = $this->sourcesFound($response, $target['marker']);

        if ($case->outcome === Outcome::Allowed) {
            $this->assertSame($expected, $found, $case->key().': own contact or file missing, or a calendar object found.');

            return;
        }

        // The owner's search proves the sources were indexed, so absence
        // from the actor's results is not vacuous.
        $ownerSearch = $this->search($target['owner'], $target['marker']);
        $this->assertSame($expected, $this->sourcesFound($ownerSearch, $target['marker']), $case->key().': owner sources not indexed.');
        $this->assertSame([], $found, $case->key().': hits from a denied scope.');
        $this->assertIdsAbsent(
            array_map(static fn (array $key): string => $key[0].':'.$key[1], $this->resultKeys($ownerSearch)),
            array_map(static fn (array $key): string => $key[0].':'.$key[1], $this->resultKeys($response)),
            $case->key(),
        );
    }

    private function runSearchContent(OwnershipCase $case): void
    {
        if ($case->variant !== null) {
            $this->runMalformedContent($case);

            return;
        }

        $target = $this->seedSearchScope($case);
        $searcher = $case->outcome === Outcome::Allowed ? $this->usernameFor($case->actor) : $target['owner'];
        // Only contacts are downloadable; calendar objects are not in search (#3035).
        $keys = array_values(array_filter(
            $this->resultKeys($this->search($searcher, $target['marker'])),
            static fn (array $key): bool => $key[0] === 'carddav',
        ));
        $this->assertNotSame([], $keys, $case->key().': no downloadable records seeded.');

        $this->assertContentOutcome($case, $keys, $target['marker']);
    }

    /**
     * @param  list<array{0: string, 1: string}>  $keys
     */
    private function assertContentOutcome(OwnershipCase $case, array $keys, string $marker): void
    {
        foreach ($keys as [$type, $key]) {
            $byId = $this->requestAs($case->actor, 'GET', '/search/results/'.$this->resultIdFor($type, $key).'/content');
            $this->assertRestOutcome($byId, $this->contentCase($case, $type, $key, 'result-id'));
            $byQuery = $this->requestAs($case->actor, 'GET', '/search/results/lookup/content?'.http_build_query(['source_type' => $type, 'source_key' => $key]));
            $this->assertRestOutcome($byQuery, $this->contentCase($case, $type, $key, 'query'));
            if ($case->outcome === Outcome::NotFound) {
                foreach ([$byId, $byQuery] as $response) {
                    $this->assertStringNotContainsString($marker, strtolower((string) $response->getContent()), $case->key().': record content in a refused response.');
                }
            }
        }
    }

    /**
     * Same expectation, with the key in the failure message.
     */
    private function contentCase(OwnershipCase $case, string $type, string $key, string $encoding): OwnershipCase
    {
        return new OwnershipCase($case->operation, $case->actor, $case->scope, $case->outcome, $case->errorCode, null, $encoding.' '.$type.' '.$key);
    }

    private function runMalformedContent(OwnershipCase $case): void
    {
        $carol = OwnershipPrincipals::CAROL;
        $uri = match ($case->variant) {
            'malformed-key' => '/search/results/'.$this->resultIdFor('caldav', $carol).'/content',
            'undecodable' => '/search/results/%25%25not-a-result%25%25/content',
            default => null,
        };
        if ($case->variant === 'file-source') {
            $this->createDriveFile($carol, null, 'zqcarolfile.md', "# carol file\n");
            $this->reindex();
            $uri = '/search/results/'.$this->resultIdFor('file', 'users/'.$carol.'/zqcarolfile.md').'/content';
        }
        if ($uri === null) {
            throw new LogicException('No malformed request for '.$case->key());
        }

        $this->assertRestOutcome($this->requestAs($case->actor, 'GET', $uri), $case);
    }
}
