<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Models\FederatedIdentity;
use App\Models\Partner;
use App\Models\User;
use App\Services\Federation\Host\PartnerDiscoveryException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Services\Jmap\JmapMethodException;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakePartnerDiscovery;
use Tests\Support\FederationHostFixtures;
use Tests\Support\InteractsWithAdminJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The trusted workspaces and their people, over urn:wgw:jmap:admin (#3232).
 */
final class FederationPartnerAdminTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use FederationHostFixtures;
    use InteractsWithAdminJmap;

    private const PARTNER = 'FederationPartner';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->setUpFederationHost();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_only_an_org_admin_may_use_the_federation_admin_types(): void
    {
        $call = [['FederationPartner/get', ['accountId' => 'bob', 'ids' => null], 'c0']];
        $this->postJson('/api/v1/jmap', ['using' => [JmapCapabilities::CORE, JmapCapabilities::ADMIN], 'methodCalls' => $call])->assertUnauthorized();

        // A member's Session has no admin capability, and `using` refuses it.
        $user = $this->userBearerToken();
        $session = $this->withBearer($user)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, (array) $session->json('capabilities'));
        $this->adminJmap($user, $call)->assertStatus(400)->assertJson(['type' => 'urn:ietf:params:jmap:error:unknownCapability']);
        $create = [['FederationPartner/set', ['accountId' => 'bob', 'create' => ['n' => ['address' => 'https://home.example']]], 'c0']];
        $this->adminJmap($user, $create)->assertStatus(400);
        $this->assertSame([], $this->discovery->requested, 'a refused caller causes no fetch');

        // Even past the Session, every method checks the role again.
        foreach (JmapMethodDispatcher::METHODS as $class) {
            if ($class::capability() !== JmapCapabilities::ADMIN) {
                continue;
            }
            $method = app($class);
            try {
                $method->handle('bob', ['accountId' => 'bob']);
                $this->fail($class::name().' answered a member');
            } catch (JmapMethodException $e) {
                $this->assertSame('forbidden', $e->errorArgs()['type'], $class::name());
            }
        }

        $admin = $this->adminBearerToken();
        $session = $this->withBearer($admin)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::ADMIN, (array) $session->json('capabilities'));
        $this->assertSame([], $this->adminList($admin, self::PARTNER));
    }

    public function test_a_demoted_admin_is_refused_at_once(): void
    {
        $admin = $this->adminBearerToken();
        $this->adminList($admin, self::PARTNER);
        User::query()->where('username', $this->adminAccount($admin))->update(['is_admin' => false]);

        $this->adminJmap($admin, [['FederationPartner/get', ['accountId' => $this->adminAccount($admin), 'ids' => null], 'c0']])
            ->assertStatus(400)->assertJson(['type' => 'urn:ietf:params:jmap:error:unknownCapability']);
    }

    public function test_add_approve_suspend_remove_and_add_again(): void
    {
        $token = $this->adminBearerToken();
        $this->discovery->serve('https://home.example', FakePartnerDiscovery::documentFor('https://home.example'));

        $added = $this->adminCreate($token, self::PARTNER, ['address' => ' Home.Example ']);
        $this->assertSame(['https://home.example', 'https://home.example', 'pending', 'metadata_document'], [$added['address'], $added['issuer'], $added['status'], $added['registration']]);
        $id = (string) $added['id'];
        $this->assertSame(['https://home.example'], $this->discovery->requested);

        $this->assertSame('partner_exists', $this->adminCreateRefused($token, self::PARTNER, ['address' => 'https://home.example'])['code']);

        // Approving needs the issuer that was shown.
        $refused = $this->adminUpdateRefused($token, self::PARTNER, $id, ['status' => 'approved', 'issuer' => 'https://other.example']);
        $this->assertSame(['forbidden', 'issuer_mismatch'], [$refused['type'], $refused['code']]);
        $this->assertSame('pending', Partner::query()->findOrFail((int) $id)->status);
        $this->assertSame('invalidProperties', $this->adminUpdateRefused($token, self::PARTNER, $id, ['status' => 'approved'])['type']);
        $this->assertSame('invalidProperties', $this->adminUpdateRefused($token, self::PARTNER, $id, ['address' => 'https://x.example'])['type']);
        $changed = $this->adminUpdate($token, self::PARTNER, $id, ['status' => 'approved', 'issuer' => 'https://home.example']);
        $this->assertNotNull($changed['approvedAt'] ?? null);
        $this->assertSame('approved', $this->adminList($token, self::PARTNER)[0]['status']);

        $person = $this->federatedPerson(Partner::query()->findOrFail((int) $id));
        $this->assertSame('active', $person->refresh()->state);

        $this->adminUpdate($token, self::PARTNER, $id, ['status' => 'suspended']);
        $this->assertSame('suspended', $person->refresh()->state);
        $this->assertSame('not_approved', $this->adminUpdateRefused($token, self::PARTNER, $id, ['status' => 'suspended'])['code']);

        $this->adminUpdate($token, self::PARTNER, $id, ['status' => 'approved', 'issuer' => 'https://home.example']);
        $this->assertSame('active', $person->refresh()->state, 'approving again brings the suspended person back');

        $this->adminDestroy($token, self::PARTNER, $id);
        $this->assertSame('ended', $person->refresh()->state);
        $this->assertSame([], $this->adminList($token, self::PARTNER));
        $this->assertSame('notFound', $this->adminUpdateRefused($token, self::PARTNER, $id, ['status' => 'approved', 'issuer' => 'https://home.example'])['type']);
        $this->assertSame('notFound', $this->adminDestroyRefused($token, self::PARTNER, $id)['type']);

        // The address can be added again: a new row, and the old identities do not revive.
        $again = $this->adminCreate($token, self::PARTNER, ['address' => 'https://home.example']);
        $this->assertNotSame($id, (string) $again['id']);
        $this->assertSame('ended', $person->refresh()->state);
    }

    public function test_every_write_moves_the_state_and_changes_names_the_records(): void
    {
        $token = $this->adminBearerToken();
        $this->discovery->serve('https://home.example', FakePartnerDiscovery::documentFor('https://home.example'));
        $this->discovery->serve('https://two.example', FakePartnerDiscovery::documentFor('https://two.example'));
        $start = (string) $this->adminCall($token, 'FederationPartner/get', ['ids' => []])['state'];

        $set = $this->adminSet($token, self::PARTNER, ['ifInState' => $start, 'create' => ['a' => ['address' => 'https://home.example'], 'b' => ['address' => 'https://two.example']]]);
        $this->assertSame($start, $set['oldState']);
        $this->assertNotSame($start, $set['newState']);
        $one = (string) $set['created']['a']['id'];
        $two = (string) $set['created']['b']['id'];
        $this->assertSame('stateMismatch', $this->adminJmap($token, [['FederationPartner/set', ['accountId' => $this->adminAccount($token), 'ifInState' => $start, 'destroy' => [$one]], 'c0']])->json('methodResponses.0.1.type'));

        $changes = $this->adminCall($token, 'FederationPartner/changes', ['sinceState' => $start]);
        $this->assertSame([[$one, $two], [], []], [$changes['created'], $changes['updated'], $changes['destroyed']]);
        $this->assertSame($set['newState'], $changes['newState']);

        $approved = $this->adminSet($token, self::PARTNER, ['update' => [$one => ['status' => 'approved', 'issuer' => 'https://home.example']], 'destroy' => [$two]]);
        $this->assertNotSame($set['newState'], $approved['newState']);
        $changes = $this->adminCall($token, 'FederationPartner/changes', ['sinceState' => $set['newState']]);
        $this->assertSame([[], [$one], [$two]], [$changes['created'], $changes['updated'], $changes['destroyed']]);

        $capped = $this->adminCall($token, 'FederationPartner/changes', ['sinceState' => $set['newState'], 'maxChanges' => 1]);
        $this->assertTrue($capped['hasMoreChanges']);
        $this->assertSame([[], [$one], []], [$capped['created'], $capped['updated'], $capped['destroyed']]);
        $rest = $this->adminCall($token, 'FederationPartner/changes', ['sinceState' => $capped['newState']]);
        $this->assertFalse($rest['hasMoreChanges']);
        $this->assertSame([$two], $rest['destroyed']);
        $this->assertSame($approved['newState'], $rest['newState']);

        $this->assertSame('cannotCalculateChanges', $this->adminJmap($token, [['FederationPartner/changes', ['accountId' => $this->adminAccount($token), 'sinceState' => 'unknown'], 'c0']])->json('methodResponses.0.1.type'));

        $query = $this->adminCall($token, 'FederationPartner/query', ['position' => 0, 'limit' => 10]);
        $this->assertSame([[$one], 1, $approved['newState']], [$query['ids'], $query['total'], $query['queryState']]);
        $this->assertSame('cannotCalculateChanges', $this->adminJmap($token, [['FederationPartner/queryChanges', ['accountId' => $this->adminAccount($token), 'sinceQueryState' => $query['queryState']], 'c0']])->json('methodResponses.0.1.type'));
    }

    public function test_suspend_and_remove_sign_the_people_out(): void
    {
        $partner = $this->approvedPartner();
        $person = $this->federatedPerson($partner);
        $before = (int) $this->federatedUser($person)->access_token_epoch;
        $token = $this->adminBearerToken();

        $this->adminUpdate($token, self::PARTNER, (string) $partner->id, ['status' => 'suspended']);
        $afterSuspend = (int) $this->federatedUser($person)->access_token_epoch;
        $this->assertGreaterThan($before, $afterSuspend);

        $this->adminDestroy($token, self::PARTNER, (string) $partner->id);
        $this->assertGreaterThan($afterSuspend, (int) $this->federatedUser($person)->access_token_epoch);
        $this->assertNull($person->refresh()->home_refresh_token);
        // The local row stays, so Team history and authored content stay attributable.
        $this->assertTrue(User::query()->where('username', $person->username)->exists());
    }

    public function test_discovery_failures_have_plain_messages_and_store_nothing(): void
    {
        $token = $this->adminBearerToken();
        $cases = [
            'https://private.example' => [PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE, 'workspace_private_address'],
            'https://down.example' => [PartnerDiscoveryException::UNREACHABLE, 'workspace_unreachable'],
            'https://notoidc.example' => [PartnerDiscoveryException::INVALID, 'workspace_not_supported'],
        ];
        foreach ($cases as $address => [$reason, $code]) {
            $this->discovery->serve($address, $reason);
            $refused = $this->adminCreateRefused($token, self::PARTNER, ['address' => $address]);
            $this->assertSame(['invalidProperties', $code], [$refused['type'], $refused['code']]);
        }
        $this->assertSame(0, Partner::query()->count());
    }

    public function test_hostile_discovery_documents_are_refused(): void
    {
        $token = $this->adminBearerToken();
        $address = 'https://evil.example';
        $hostile = [
            'issuer on another origin' => ['issuer' => 'https://home.example'],
            'authorization endpoint elsewhere' => ['authorization_endpoint' => 'https://phish.example/authorize'],
            'token endpoint elsewhere' => ['token_endpoint' => 'https://phish.example/token'],
            'keys elsewhere' => ['jwks_uri' => 'https://phish.example/keys'],
            'endpoint on plain http' => ['token_endpoint' => 'http://evil.example/token'],
            'implicit flow only' => ['response_types_supported' => ['id_token']],
            'no S256' => ['code_challenge_methods_supported' => ['plain']],
            'only HMAC' => ['id_token_signing_alg_values_supported' => ['HS256', 'none']],
            'issuer missing' => ['issuer' => null],
        ];
        foreach ($hostile as $label => $override) {
            $this->discovery->serve($address, FakePartnerDiscovery::documentFor($address, $override));
            $this->assertSame('workspace_not_supported', $this->adminCreateRefused($token, self::PARTNER, ['address' => $address])['code'], $label);
            $this->assertSame(0, Partner::query()->count(), $label);
        }
    }

    public function test_addresses_that_are_not_public_https_origins_are_refused_before_any_fetch(): void
    {
        $token = $this->adminBearerToken();
        foreach (['https://home.example/sub', 'ftp://home.example', 'https://user@home.example', 'https://10.0.0.5', 'https://[2001:db8::1]:8443', 'https://intranet', 'https://home.example?x=1', '', 'javascript:alert(1)'] as $address) {
            $this->assertSame('invalidProperties', $this->adminCreateRefused($token, self::PARTNER, ['address' => $address])['type'], $address);
        }
        $this->assertSame('invalidProperties', $this->adminCreateRefused($token, self::PARTNER, ['address' => 42])['type']);
        $this->assertSame([], $this->discovery->requested);
    }

    public function test_manual_registration_keeps_the_secret_encrypted_and_never_returns_it(): void
    {
        $token = $this->adminBearerToken();
        $this->discovery->serve('https://nc.example', FakePartnerDiscovery::documentFor('https://nc.example'));

        $this->assertSame('invalid_registration', $this->adminCreateRefused($token, self::PARTNER, ['address' => 'https://nc.example', 'registration' => 'manual'])['code']);
        $answer = $this->adminSet($token, self::PARTNER, ['create' => ['n' => [
            'address' => 'https://nc.example',
            'registration' => 'manual',
            'clientId' => 'client-123',
            'clientSecret' => 's3cret-value',
        ]]]);
        $created = $answer['created']['n'];
        $this->assertSame(['manual', 'client-123', true], [$created['registration'], $created['clientId'], $created['hasClientSecret']]);
        $this->assertStringNotContainsString('s3cret-value', (string) json_encode($answer));

        $partner = Partner::query()->findOrFail((int) $created['id']);
        $this->assertStringNotContainsString('s3cret-value', (string) $partner->client_secret_encrypted);
        $this->assertSame('s3cret-value', $partner->clientSecret());
        $this->assertStringNotContainsString('s3cret-value', (string) json_encode($this->adminList($token, self::PARTNER)));

        // A client id with a metadata-document partner makes no sense.
        $this->discovery->serve('https://home.example', FakePartnerDiscovery::documentFor('https://home.example'));
        $this->assertSame('invalid_registration', $this->adminCreateRefused($token, self::PARTNER, ['address' => 'https://home.example', 'clientId' => 'x'])['code']);

        // An undecryptable secret fails that row's secret only, not a list.
        $partner->forceFill(['client_secret_encrypted' => 'not-a-valid-cipher'])->save();
        $this->assertNull($partner->refresh()->clientSecret());
        $this->assertCount(1, $this->adminList($token, self::PARTNER));
    }

    public function test_partner_adds_are_rate_limited_per_admin(): void
    {
        $token = $this->adminBearerToken();
        for ($i = 0; $i < 10; $i++) {
            $this->assertSame('invalidProperties', $this->adminCreateRefused($token, self::PARTNER, ['address' => "https://h{$i}.example"])['type']);
        }
        $refused = $this->adminCreateRefused($token, self::PARTNER, ['address' => 'https://h99.example']);
        $this->assertSame(['rateLimit', 'rate_limited'], [$refused['type'], $refused['code']]);
        $this->assertGreaterThanOrEqual(1, $refused['retryAfter']);
        $this->assertCount(10, $this->discovery->requested, 'the limit runs before the fetch');
    }

    public function test_partner_isolation_an_identity_belongs_to_its_own_partner(): void
    {
        $a = $this->approvedPartner('https://a.example');
        $b = $this->approvedPartner('https://b.example');

        // The same sub at two partners is two people with two accounts.
        $one = $this->federatedPerson($a, 'anna', 'same-sub');
        $two = $this->federatedPerson($b, 'anna', 'same-sub');
        $this->assertNotSame($one->username, $two->username);
        $this->assertNotSame($one->id, $two->id);

        // The subject is case-sensitive.
        $upper = $this->federatedPerson($a, 'bert', 'Same-Sub');
        $this->assertNotSame($one->id, $upper->id);

        // Suspending one partner leaves the other's people alone.
        $this->adminUpdate($this->adminBearerToken(), self::PARTNER, (string) $a->id, ['status' => 'suspended']);
        $this->assertSame('suspended', $one->refresh()->state);
        $this->assertSame('active', $two->refresh()->state);
        $this->assertSame(FederatedIdentity::ACTIVE, FederatedIdentity::query()->findOrFail($two->id)->state);
    }

    public function test_people_and_open_invitations_are_listed_per_workspace(): void
    {
        $partner = $this->approvedPartner();
        $other = $this->approvedPartner('https://other.example');
        $this->federatedPerson($partner, 'anna', 'sub-anna');
        $this->federatedPerson($other, 'zed', 'sub-zed');
        $token = $this->adminBearerToken();
        $this->adminCreate($token, 'FederationInvitation', ['partnerId' => (string) $partner->id, 'homeUsername' => 'Bert']);

        // One request, two lists: what the old people route answered.
        $id = (string) $partner->id;
        $calls = [
            ['FederationIdentity/query', ['accountId' => $this->adminAccount($token), 'filter' => ['partnerId' => $id]], 'q1'],
            ['FederationIdentity/get', ['accountId' => $this->adminAccount($token), '#ids' => ['resultOf' => 'q1', 'name' => 'FederationIdentity/query', 'path' => '/ids']], 'g1'],
            ['FederationInvitation/query', ['accountId' => $this->adminAccount($token), 'filter' => ['partnerId' => $id]], 'q2'],
            ['FederationInvitation/get', ['accountId' => $this->adminAccount($token), '#ids' => ['resultOf' => 'q2', 'name' => 'FederationInvitation/query', 'path' => '/ids']], 'g2'],
        ];
        $answers = $this->adminJmap($token, $calls)->assertOk()->json('methodResponses');
        $people = $answers[1][1]['list'];
        $invitations = $answers[3][1]['list'];
        $this->assertSame([['anna@home.example', 'active', 'Anna from Home']], array_map(static fn (array $p): array => [$p['homeAddress'], $p['state'], $p['displayName']], $people));
        $this->assertSame(['bert@home.example'], array_column($invitations, 'homeAddress'));
        $this->assertStringNotContainsString('token', (string) json_encode($answers));
        $this->assertCount(2, $this->adminList($token, 'FederationIdentity'));

        $this->assertSame([], $this->adminList($token, 'FederationIdentity', ['partnerId' => '99999']));
        $this->assertSame('unsupportedFilter', $this->adminJmap($token, [['FederationIdentity/query', ['accountId' => $this->adminAccount($token), 'filter' => ['state' => 'active']], 'c0']])->json('methodResponses.0.1.type'));
    }

    public function test_block_and_unblock_an_identity(): void
    {
        $partner = $this->approvedPartner();
        $person = $this->federatedPerson($partner);
        $token = $this->adminBearerToken();
        $epoch = (int) $this->federatedUser($person)->access_token_epoch;
        $id = (string) $person->id;
        $before = (string) $this->adminCall($token, 'FederationIdentity/get', ['ids' => [$id]])['state'];

        $this->adminUpdate($token, 'FederationIdentity', $id, ['state' => 'blocked']);
        $this->assertSame('blocked', $this->adminList($token, 'FederationIdentity')[0]['state']);
        $user = $this->federatedUser($person);
        $this->assertFalse($user->isEnabled(), 'the per-request enabled check stops a blocked person');
        $this->assertGreaterThan($epoch, (int) $user->access_token_epoch);
        $this->assertSame([$id], $this->adminCall($token, 'FederationIdentity/changes', ['sinceState' => $before])['updated']);

        // Approving the partner again, or inviting, never lifts a block.
        $this->adminUpdate($token, self::PARTNER, (string) $partner->id, ['status' => 'suspended']);
        $this->adminUpdate($token, self::PARTNER, (string) $partner->id, ['status' => 'approved', 'issuer' => $partner->issuer]);
        $this->assertSame('blocked', $person->refresh()->state);
        $this->assertSame('identity_blocked', $this->adminCreateRefused($token, 'FederationInvitation', ['partnerId' => (string) $partner->id, 'homeUsername' => 'anna'])['code']);

        $this->adminUpdate($token, 'FederationIdentity', $id, ['state' => 'ended']);
        $this->assertSame('ended', $person->refresh()->state);
        $this->assertTrue($this->federatedUser($person)->isEnabled());
        $this->assertSame('notFound', $this->adminUpdateRefused($token, 'FederationIdentity', '99999', ['state' => 'blocked'])['type']);
        $this->assertSame('invalidProperties', $this->adminUpdateRefused($token, 'FederationIdentity', $id, ['state' => 'active'])['type']);
        $this->assertSame('forbidden', $this->adminDestroyRefused($token, 'FederationIdentity', $id)['type']);
        $this->assertSame('forbidden', $this->adminCreateRefused($token, 'FederationIdentity', ['username' => 'x'])['type']);

        // Only a blocked person can be unblocked.
        $active = $this->federatedPerson($partner, 'cleo', 'sub-cleo');
        $this->assertSame('not_blocked', $this->adminUpdateRefused($token, 'FederationIdentity', (string) $active->id, ['state' => 'ended'])['code']);
    }
}
