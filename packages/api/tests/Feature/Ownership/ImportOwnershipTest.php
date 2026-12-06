<?php

declare(strict_types=1);

namespace Tests\Feature\Ownership;

use App\Models\Addressbook;
use App\Models\Card;
use App\Models\ImportJob;
use App\Services\Contacts\AddressBookCollectionUris;
use App\Services\Jmap\Blobs\JmapBlobService;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Testing\TestResponse;
use LogicException;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\Ownership\Actor;
use Tests\Support\Ownership\Outcome;
use Tests\Support\Ownership\OwnershipAssertions;
use Tests\Support\Ownership\OwnershipCase;
use Tests\Support\Ownership\OwnershipPrincipals;
use Tests\Support\Ownership\OwnershipRegistry;
use Tests\Support\Ownership\OwnershipSuite;
use Tests\Support\Ownership\OwnershipWorld;
use Tests\Support\Ownership\Scope;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Ownership matrix for the import queue (#2388): JMAP Import/set, Import/get
 * and Import/step with the vCard kind.
 *
 * Import/set follows the write access of the target address book: an own book
 * and a write share work, a read share is `forbidden`, an invisible or revoked
 * book is `targetNotFound` (the `notFound` row). A job belongs to the principal
 * that made it: another principal's job is `notFound` to get and step, and a
 * step re-checks the target, so a share that was lowered or revoked mid-import
 * stops the job. Invisible user-owned books are addressed by the `shared-<id>`
 * the actor would see, because `default` always names the actor's own book.
 */
final class ImportOwnershipTest extends WgwDatabaseTestCase implements OwnershipSuite
{
    use OwnershipAssertions;
    use OwnershipWorld;

    private const SET = 'Import/set';

    private const GET = 'Import/get';

    private const STEP = 'Import/step';

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::IMPORT, JmapCapabilities::CONTACTS];

    public static function ownershipCases(): array
    {
        $key = OwnershipRegistry::jmapKey(...);
        $cases = [];
        foreach (Actor::signedIn() as $actor) {
            $cases[] = OwnershipCase::of($key(self::SET), $actor, Scope::OwnUser, Outcome::Allowed);
            $cases[] = OwnershipCase::of($key(self::SET), $actor, Scope::OtherUser, Outcome::NotFound);
            $cases[] = OwnershipCase::of($key(self::SET), $actor, Scope::UserToActorRead, Outcome::Forbidden);
            $cases[] = OwnershipCase::of($key(self::SET), $actor, Scope::UserToActorWrite, Outcome::Allowed);
            $cases[] = OwnershipCase::of($key(self::SET), $actor, Scope::GrantRevoked, Outcome::NotFound);
            foreach ([self::GET, self::STEP] as $method) {
                $cases[] = OwnershipCase::of($key($method), $actor, Scope::OwnUser, Outcome::Allowed);
                $cases[] = OwnershipCase::of($key($method), $actor, Scope::OtherUser, Outcome::NotFound);
            }
            // The share is lowered to read-only, or revoked, after the job started.
            $cases[] = OwnershipCase::of($key(self::STEP), $actor, Scope::UserToActorRead, Outcome::Forbidden)->variant('downgraded');
            $cases[] = OwnershipCase::of($key(self::STEP), $actor, Scope::GrantRevoked, Outcome::NotFound)->variant('revoked');
        }
        foreach ([self::SET, self::GET, self::STEP] as $method) {
            $cases[] = OwnershipCase::of($key($method), Actor::Member, Scope::OtherUser, Outcome::AccountNotFound)->variant('foreign-account');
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
        $this->seedOwnershipWorldForImport();
        $method = substr($case->operation, strlen(OwnershipRegistry::jmapKey('')));
        $self = $this->usernameFor($case->actor);

        if ($case->variant === 'foreign-account') {
            $carolJob = $this->createJob(OwnershipPrincipals::CAROL, 'default');
            $args = $method === self::SET
                ? ['create' => ['a' => ['kind' => 'vcard', 'blobId' => $this->blob(OwnershipPrincipals::CAROL), 'targetId' => 'default']]]
                : ['id' => $carolJob['id'], 'ids' => [$carolJob['id']]];
            $response = $this->actorCall($case, $method, ['accountId' => OwnershipPrincipals::CAROL] + $args);
            $this->assertJmapMethodError($response, 'accountNotFound', $case);
            $this->assertStringNotContainsString($carolJob['id'], (string) $response->getContent(), $case->key());
            $this->assertSame(0, (int) ImportJob::query()->where('job_id', $carolJob['id'])->value('item_cursor'), $case->key().': the job did not move.');

            return;
        }

        match ($method) {
            self::SET => $this->runSet($case, $self),
            self::GET => $this->runGet($case, $self),
            self::STEP => $this->runStep($case, $self),
            default => throw new LogicException('No runner for '.$method),
        };
    }

    private function runSet(OwnershipCase $case, string $self): void
    {
        $target = $this->seedBook($case->scope, $self);
        $response = $this->actorCall($case, self::SET, ['accountId' => $self, 'create' => ['a' => [
            'kind' => 'vcard', 'blobId' => $this->blob($self), 'targetId' => $target['actorBookId'],
        ]]]);

        $args = (array) $response->json('methodResponses.0.1');
        $created = is_array($args['created'] ?? null) ? $args['created'] : [];
        $notCreated = is_array($args['notCreated'] ?? null) ? $args['notCreated'] : [];
        match ($case->outcome) {
            Outcome::Allowed => $this->assertArrayHasKey('a', $created, $case->key().': '.$response->getContent()),
            Outcome::NotFound => $this->assertSame('targetNotFound', $notCreated['a']['type'] ?? null, $case->key().': '.$response->getContent()),
            Outcome::Forbidden => $this->assertSame('forbidden', $notCreated['a']['type'] ?? null, $case->key().': '.$response->getContent()),
            default => throw new LogicException($case->outcome->value.' is not an Import/set outcome.'),
        };
        if ($case->outcome !== Outcome::Allowed) {
            $this->assertSame(0, ImportJob::query()->where('username', $self)->count(), $case->key().': no job is created.');
            $this->assertSame(0, $this->cardCount($target['owner']) - $target['cardsBefore'], $case->key().': nothing was written.');
        }
    }

    private function runGet(OwnershipCase $case, string $self): void
    {
        $owner = $case->scope === Scope::OwnUser ? $self : OwnershipPrincipals::CAROL;
        $job = $this->createJob($owner, 'default');

        $response = $this->actorCall($case, self::GET, ['accountId' => $self, 'ids' => [$job['id']]]);

        $this->assertJmapGetOutcome($response, $job['id'], $case);
        if ($case->outcome === Outcome::NotFound) {
            $this->assertStringNotContainsString($job['blobId'], (string) $response->getContent(), $case->key());
        }
    }

    private function runStep(OwnershipCase $case, string $self): void
    {
        if (in_array($case->variant, ['downgraded', 'revoked'], true)) {
            $target = $this->seedBook(Scope::UserToActorWrite, $self);
            $job = $this->createJob($self, $target['actorBookId']);
            $this->share($target['owner'], $target['ownerBookId'], $self, $case->variant === 'downgraded' ? ['mayRead' => true] : null);
            $before = $this->cardCount($target['owner']);

            $response = $this->actorCall($case, self::STEP, ['accountId' => $self, 'id' => $job['id']]);

            $this->assertJmapMethodError($response, $case->outcome === Outcome::Forbidden ? 'forbidden' : 'targetNotFound', $case);
            $this->assertSame($before, $this->cardCount($target['owner']), $case->key().': a stopped job writes nothing.');

            return;
        }

        $owner = $case->scope === Scope::OwnUser ? $self : OwnershipPrincipals::CAROL;
        $job = $this->createJob($owner, 'default');
        $before = $this->cardCount($owner);

        $response = $this->actorCall($case, self::STEP, ['accountId' => $self, 'id' => $job['id']]);

        if ($case->outcome === Outcome::Allowed) {
            $this->assertSame('Import/step', $response->json('methodResponses.0.0'), $case->key().': '.$response->getContent());
            $this->assertGreaterThan($before, $this->cardCount($owner));

            return;
        }
        $this->assertJmapMethodError($response, 'notFound', $case);
        $this->assertSame($before, $this->cardCount($owner), $case->key().': the owner\'s job did not move.');
    }

    /**
     * @return array{owner: string, ownerBookId: string, actorBookId: string, cardsBefore: int}
     */
    private function seedBook(Scope $scope, string $self): array
    {
        $default = AddressBookCollectionUris::PERSONAL_DEFAULT;
        if ($scope === Scope::OwnUser) {
            return ['owner' => $self, 'ownerBookId' => $default, 'actorBookId' => $default, 'cardsBefore' => $this->cardCount($self)];
        }
        $owner = OwnershipPrincipals::CAROL;
        $bookPk = (int) Addressbook::query()->where('principaluri', 'principals/'.$owner)->value('id');
        $shared = AddressBookCollectionUris::sharedApiId($bookPk);
        match ($scope) {
            Scope::UserToActorRead => $this->share($owner, $default, $self, ['mayRead' => true]),
            Scope::UserToActorWrite => $this->share($owner, $default, $self, ['mayRead' => true, 'mayWrite' => true]),
            Scope::GrantRevoked => (function () use ($owner, $default, $self): void {
                $this->share($owner, $default, $self, ['mayRead' => true, 'mayWrite' => true]);
                $this->share($owner, $default, $self, null);
            })(),
            default => null,
        };

        return ['owner' => $owner, 'ownerBookId' => $default, 'actorBookId' => $shared, 'cardsBefore' => $this->cardCount($owner)];
    }

    /**
     * @return array<string, mixed>
     */
    private function createJob(string $username, string $targetId): array
    {
        $response = $this->jmap($username, [[self::SET, ['accountId' => $username, 'create' => ['a' => [
            'kind' => 'vcard', 'blobId' => $this->blob($username), 'targetId' => $targetId,
        ]]], 'j']]);
        $job = $response->json('methodResponses.0.1.created.a');
        $this->assertIsArray($job, $username.' could not create a job: '.$response->getContent());

        return $job;
    }

    private function blob(string $username): string
    {
        $card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Imported by {$username}\r\nUID:import-ownership-{$username}\r\nEND:VCARD\r\n";

        return app(JmapBlobService::class)->store($username, 'text/vcard', $card)['blobId'];
    }

    /**
     * @param  array<string, bool>|null  $rights
     */
    private function share(string $owner, string $bookId, string $grantee, ?array $rights): void
    {
        $response = $this->jmap($owner, [['AddressBook/set', ['accountId' => $owner, 'update' => [
            $bookId => ['shareWith' => [$grantee => $rights]],
        ]], 's']]);
        $this->assertArrayHasKey($bookId, (array) $response->json('methodResponses.0.1.updated'), 'share failed: '.$response->getContent());
    }

    private function cardCount(string $username): int
    {
        return Card::query()->whereHas('addressbook', fn ($q) => $q->where('principaluri', 'principals/'.$username))->count();
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     */
    private function jmap(string $username, array $calls): TestResponse
    {
        return $this->requestAsUsername($username, 'POST', '/jmap', ['using' => self::USING, 'methodCalls' => $calls])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $args
     */
    private function actorCall(OwnershipCase $case, string $method, array $args): TestResponse
    {
        return $this->jmapAs($case->actor, [[$method, $args, 'c']], self::USING);
    }

    private function seedOwnershipWorldForImport(): void
    {
        // Each user has a default address book once its provisioner ran; a first
        // read creates it, like the first visit of the app does.
        foreach ([OwnershipPrincipals::MEMBER, OwnershipPrincipals::ADMIN, OwnershipPrincipals::CAROL] as $username) {
            $this->jmap($username, [['AddressBook/get', ['accountId' => $username, 'ids' => null], 'p']]);
        }
    }

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedOwnershipWorld();
        config(['wgw.jmap.maintenance_share' => 0]);
    }
}
