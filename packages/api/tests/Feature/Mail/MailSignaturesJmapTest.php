<?php

declare(strict_types=1);

namespace Tests\Feature\Mail;

use App\Models\MailAccount;
use App\Models\MailSignature;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Mail\MailAccountStore;
use App\Services\Mail\Signatures\MailSignatureStore;
use Tests\Support\WgwDatabaseTestCase;

/**
 * MailSignature over JMAP (#401): each user's own signatures, any number, each for the mailboxes
 * they pick, the same on every device. Identity/get shows the first one for a mailbox, read-only.
 */
final class MailSignaturesJmapTest extends WgwDatabaseTestCase
{
    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
        $this->seedWgwUser('bob', displayName: 'Bob');
        $this->seedSharedTeam('studio', 'alice', 'bob');
    }

    public function test_signatures_are_created_read_in_order_and_the_first_is_the_identity_signature(): void
    {
        $personal = $this->mailbox(MailAccount::OWNER_USER, 'alice');
        $team = $this->mailbox(MailAccount::OWNER_TEAM, 'studio');

        $set = $this->setSignatures('alice', ['create' => [
            'short' => ['name' => 'Short', 'text' => 'A', 'sortOrder' => 2, 'accountIds' => [$personal, $team]],
            'work' => ['name' => 'Work', 'text' => "Alice\nStudio & co", 'sortOrder' => 1, 'accountIds' => [$team]],
        ]]);
        $this->assertSame([], (array) $set['notCreated']);
        $ids = array_map(static fn (array $created): string => $created['id'], $set['created']);

        // Another device (a new token) reads the same list, in sortOrder.
        $this->tokens = [];
        $got = $this->signatures('alice');
        $this->assertSame([
            ['id' => $ids['work'], 'name' => 'Work', 'text' => "Alice\nStudio & co", 'sortOrder' => 1, 'accountIds' => [$team]],
            ['id' => $ids['short'], 'name' => 'Short', 'text' => 'A', 'sortOrder' => 2, 'accountIds' => [$personal, $team]],
        ], $got['list']);
        $this->assertSame($set['newState'], $got['state']);

        $this->assertSame('Alice
Studio & co', $this->identity('alice', $team)['textSignature']);
        $this->assertSame('Alice<br>
Studio &amp; co', $this->identity('alice', $team)['htmlSignature']);
        $this->assertSame('A', $this->identity('alice', $personal)['textSignature']);
    }

    public function test_each_user_sees_only_their_own_signatures_on_a_team_mailbox_too(): void
    {
        $team = $this->mailbox(MailAccount::OWNER_TEAM, 'studio');
        $set = $this->setSignatures('alice', ['create' => ['a' => ['name' => 'Alice', 'text' => 'Alice, Studio', 'accountIds' => [$team]]]]);
        $aliceId = $set['created']['a']['id'];
        $aliceIdentityState = $this->identityState('alice', $team);

        $this->assertSame([], $this->signatures('bob')['list']);
        $this->assertSame([$aliceId], $this->signatures('bob', [$aliceId])['notFound']);
        // Bob's Identity on the same Team mailbox carries no signature of Alice's, and its own state.
        $this->assertSame('', $this->identity('bob', $team)['textSignature']);
        $this->assertNotSame($aliceIdentityState, $this->identityState('bob', $team));

        // Bob can neither change nor remove Alice's signature.
        $bob = $this->setSignatures('bob', ['update' => [$aliceId => ['text' => 'Bob']], 'destroy' => [$aliceId]]);
        $this->assertSame('notFound', $bob['notUpdated'][$aliceId]['type']);
        $this->assertSame('notFound', $bob['notDestroyed'][$aliceId]['type']);
        $this->assertSame('Alice, Studio', MailSignature::query()->sole()->text);
    }

    public function test_another_users_account_is_not_found(): void
    {
        $this->setSignatures('alice', ['create' => ['a' => ['name' => 'A', 'text' => 'Alice']]]);

        foreach ([
            ['MailSignature/get', ['accountId' => 'alice', 'ids' => null]],
            ['MailSignature/changes', ['accountId' => 'alice', 'sinceState' => '0:']],
            ['MailSignature/set', ['accountId' => 'alice', 'create' => ['b' => ['name' => 'B', 'text' => 'Bob']]]],
        ] as [$method, $args]) {
            $this->assertSame(['error', 'accountNotFound'], [$this->jmapCall('bob', $method, $args)[0], $this->jmapCall('bob', $method, $args)[1]['type']], $method);
        }
        $this->assertSame(['Alice'], MailSignature::query()->pluck('text')->all());
    }

    public function test_a_save_from_another_device_is_refused_and_changes_say_what_moved(): void
    {
        $personal = $this->mailbox(MailAccount::OWNER_USER, 'alice');
        $first = $this->setSignatures('alice', ['create' => ['a' => ['name' => 'A', 'text' => 'A', 'accountIds' => [$personal]]]]);
        $a = $first['created']['a']['id'];
        $start = $first['newState'];

        $second = $this->setSignatures('alice', ['ifInState' => $start, 'create' => ['b' => ['name' => 'B', 'text' => 'B']], 'update' => [$a => ['name' => 'A2']]]);
        $b = $second['created']['b']['id'];
        // The other device still holds the first state: its write is refused whole.
        $stale = $this->jmapCall('alice', 'MailSignature/set', ['accountId' => 'alice', 'ifInState' => $start, 'destroy' => [$a]]);
        $this->assertSame(['error', 'stateMismatch'], [$stale[0], $stale[1]['type']]);

        $changes = $this->changes('alice', $start);
        $this->assertSame([[$b], [$a], []], [$changes['created'], $changes['updated'], $changes['destroyed']]);
        $this->setSignatures('alice', ['destroy' => [$a]]);
        $this->assertSame([$a], $this->changes('alice', $second['newState'])['destroyed']);
        $this->assertSame([[], [], []], array_values(array_intersect_key($this->changes('alice', $this->signatures('alice')['state']), array_flip(['created', 'updated', 'destroyed']))));
    }

    public function test_a_mailbox_the_caller_cannot_use_is_dropped(): void
    {
        $bobs = $this->mailbox(MailAccount::OWNER_USER, 'bob');
        $personal = $this->mailbox(MailAccount::OWNER_USER, 'alice');

        $id = $this->setSignatures('alice', ['create' => ['a' => ['name' => 'A', 'text' => 'A', 'accountIds' => [$bobs, 'mail-unknown00', $personal]]]])['created']['a']['id'];

        $this->assertSame([$personal], $this->signatures('alice', [$id])['list'][0]['accountIds']);
        $this->assertSame('["user"]', MailSignature::query()->sole()->owners);
        // Bob's own mailbox shows Bob no signature of Alice's.
        $this->assertSame('', $this->identity('bob', $bobs)['textSignature']);
    }

    public function test_a_signature_stays_with_a_mailbox_that_is_connected_again(): void
    {
        $team = $this->mailbox(MailAccount::OWNER_TEAM, 'studio');
        $set = $this->setSignatures('alice', ['create' => ['a' => ['name' => 'A', 'text' => 'Alice', 'accountIds' => [$team]]]]);
        $id = $set['created']['a']['id'];

        // The Team disconnects its mailbox: the signature is for no mailbox Alice sees, and that is a change.
        app(MailAccountStore::class)->deleteOwner(MailAccount::OWNER_TEAM, 'studio');
        $this->assertSame([], $this->signatures('alice')['list'][0]['accountIds']);
        $this->assertSame([$id], $this->changes('alice', $set['newState'])['updated']);
        // An update in the meantime keeps the hidden mailbox.
        $this->setSignatures('alice', ['update' => [$id => ['name' => 'Renamed', 'accountIds' => []]]]);

        // Connected again, the mailbox has a new account id, and the signature is back for it.
        $again = $this->mailbox(MailAccount::OWNER_TEAM, 'studio');
        $this->assertNotSame($team, $again);
        $this->assertSame(['Renamed', [$again]], [$this->signatures('alice')['list'][0]['name'], $this->signatures('alice')['list'][0]['accountIds']]);
        $this->assertSame('Alice', $this->identity('alice', $again)['textSignature']);
    }

    public function test_invalid_signatures_are_refused_and_the_count_is_capped(): void
    {
        $bad = [
            'no name' => ['text' => 'A'],
            'blank name' => ['name' => ' ', 'text' => 'A'],
            'long name' => ['name' => str_repeat('n', MailSignatureStore::MAX_NAME + 1), 'text' => 'A'],
            'no text' => ['name' => 'A'],
            'blank text' => ['name' => 'A', 'text' => "\n"],
            'long text' => ['name' => 'A', 'text' => str_repeat('t', MailSignatureStore::MAX_TEXT + 1)],
            'negative order' => ['name' => 'A', 'text' => 'A', 'sortOrder' => -1],
            'accountIds not a list' => ['name' => 'A', 'text' => 'A', 'accountIds' => 'mail-x'],
            'unknown property' => ['name' => 'A', 'text' => 'A', 'colour' => 'red'],
            'server-set id' => ['id' => 's1', 'name' => 'A', 'text' => 'A'],
            'clientId not a string' => ['clientId' => 7, 'name' => 'A', 'text' => 'A'],
            'clientId with a space' => ['clientId' => 'a b', 'name' => 'A', 'text' => 'A'],
        ];
        $set = $this->setSignatures('alice', ['create' => $bad]);
        $this->assertSame([], (array) $set['created']);
        foreach (array_keys($bad) as $case) {
            $this->assertSame('invalidProperties', $set['notCreated'][$case]['type'], $case);
        }

        $id = $this->setSignatures('alice', ['create' => ['ok' => ['name' => 'A', 'text' => 'A']]])['created']['ok']['id'];
        $this->assertSame('invalidProperties', $this->setSignatures('alice', ['update' => [$id => ['text' => '']]])['notUpdated'][$id]['type']);
        $this->assertSame('A', MailSignature::query()->sole()->text);

        $rows = [];
        for ($i = 1; $i < MailSignatureStore::MAX_SIGNATURES; $i++) {
            $rows[] = ['username' => 'alice', 'name' => 'S', 'text' => 'S', 'sort_order' => $i, 'owners' => '[]', 'version' => 1, 'created_at' => 1, 'updated_at' => 1];
        }
        MailSignature::query()->insert($rows);
        $this->assertSame('overQuota', $this->setSignatures('alice', ['create' => ['one' => ['name' => 'A', 'text' => 'A']]])['notCreated']['one']['type']);
    }

    public function test_a_create_sent_again_with_its_client_id_makes_one_signature(): void
    {
        $create = ['create' => ['sig-1' => ['clientId' => 'sig-1', 'name' => 'Work', 'text' => 'Alice']]];
        $first = $this->setSignatures('alice', $create)['created']['sig-1']['id'];
        // The answer was lost (a closed tab, the connection dropped); the queue sends it again.
        $again = $this->setSignatures('alice', $create)['created']['sig-1']['id'];

        $this->assertSame($first, $again);
        $this->assertSame([$first], array_column($this->signatures('alice')['list'], 'id'));
        $this->assertArrayNotHasKey('clientId', $this->signatures('alice')['list'][0]);

        // Another user's create with the same client id is their own.
        $bob = $this->setSignatures('bob', $create)['created']['sig-1']['id'];
        $this->assertNotSame($first, $bob);
        $this->assertSame(2, MailSignature::query()->count());

        // A client id is set on create only.
        $this->assertSame('invalidProperties', $this->setSignatures('alice', ['update' => [$first => ['clientId' => 'sig-2']]])['notUpdated'][$first]['type']);
    }

    public function test_a_deleted_user_leaves_no_signatures(): void
    {
        $this->setSignatures('alice', ['create' => ['a' => ['name' => 'A', 'text' => 'A']]]);

        app(AdminUserProvisionerService::class)->delete('alice');

        $this->assertSame(0, MailSignature::query()->where('username', 'alice')->count());
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function setSignatures(string $username, array $args): array
    {
        $answer = $this->jmapCall($username, 'MailSignature/set', ['accountId' => $username, ...$args]);
        $this->assertSame('MailSignature/set', $answer[0], (string) json_encode($answer));

        return $answer[1];
    }

    /**
     * @param  list<string>|null  $ids
     * @return array<string, mixed>
     */
    private function signatures(string $username, ?array $ids = null): array
    {
        return $this->jmapCall($username, 'MailSignature/get', ['accountId' => $username, 'ids' => $ids])[1];
    }

    /** @return array<string, mixed> */
    private function changes(string $username, string $since): array
    {
        $answer = $this->jmapCall($username, 'MailSignature/changes', ['accountId' => $username, 'sinceState' => $since]);
        $this->assertSame('MailSignature/changes', $answer[0], (string) json_encode($answer));

        return $answer[1];
    }

    /** @return array<string, mixed> */
    private function identity(string $username, string $accountId): array
    {
        $answer = $this->jmapCall($username, 'Identity/get', ['accountId' => $accountId, 'ids' => null]);
        $this->assertSame('Identity/get', $answer[0], (string) json_encode($answer));

        return $answer[1]['list'][0];
    }

    private function identityState(string $username, string $accountId): string
    {
        return $this->jmapCall($username, 'Identity/get', ['accountId' => $accountId, 'ids' => null])[1]['state'];
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array{0: string, 1: array<string, mixed>}
     */
    private function jmapCall(string $username, string $method, array $args): array
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);
        $response = $this->withBearer($this->tokens[$username])->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::MAIL_SIGNATURES, JmapCapabilities::MAIL_IETF, JmapCapabilities::SUBMISSION],
            'methodCalls' => [[$method, $args, 'c']],
        ])->assertOk();

        return [$response->json('methodResponses.0.0'), $response->json('methodResponses.0.1')];
    }

    /** A connected mailbox without a server behind it; answers its JMAP account id. */
    private function mailbox(string $ownerType, string $ownerId): string
    {
        return app(MailAccountStore::class)->save($ownerType, $ownerId, [
            'display_name' => 'Box', 'email' => $ownerId.'@example.org',
            'imap_host' => 'imap.example.org', 'imap_port' => 993, 'imap_security' => 'ssl', 'imap_login' => $ownerId,
            'smtp_host' => 'smtp.example.org', 'smtp_port' => 465, 'smtp_security' => 'ssl', 'smtp_login' => null,
        ], 'secret', null, false)->jmap_id;
    }
}
