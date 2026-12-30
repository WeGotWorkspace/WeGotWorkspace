<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Models\FederatedIdentity;
use App\Models\Partner;
use App\Models\User;
use App\Services\Federation\Host\PartnerDiscoveryException;
use Tests\Support\AdminTestFixtures;
use Tests\Support\FakePartnerDiscovery;
use Tests\Support\FederationHostFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class FederationPartnerAdminTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;
    use FederationHostFixtures;

    private const BASE = '/api/v1/admin/federation';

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

    public function test_only_an_org_admin_may_use_the_federation_admin_api(): void
    {
        $this->getJson(self::BASE.'/partners')->assertUnauthorized();
        $this->withBearer($this->userBearerToken())->getJson(self::BASE.'/partners')->assertForbidden();
        $this->withBearer($this->userBearerToken())->postJson(self::BASE.'/partners', ['address' => 'https://home.example'])->assertForbidden();
        $this->assertSame([], $this->discovery->requested, 'a refused caller causes no fetch');
        $this->withBearer($this->adminBearerToken())->getJson(self::BASE.'/partners')->assertOk()->assertJsonPath('list', [])->assertJsonMissingPath('partners');
    }

    public function test_add_approve_suspend_remove_and_add_again(): void
    {
        $token = $this->adminBearerToken();
        $this->discovery->serve('https://home.example', FakePartnerDiscovery::documentFor('https://home.example'));

        $added = $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => ' Home.Example '])
            ->assertCreated()
            ->assertJson(['address' => 'https://home.example', 'issuer' => 'https://home.example', 'status' => 'pending', 'registration' => 'metadata_document']);
        $id = (int) $added->json('id');
        $this->assertSame(['https://home.example'], $this->discovery->requested);

        $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => 'https://home.example'])->assertStatus(409);

        // Approving needs the issuer that was shown.
        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/approve", ['issuer' => 'https://other.example'])->assertStatus(409);
        $this->assertSame('pending', Partner::query()->findOrFail($id)->status);
        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/approve", ['issuer' => 'https://home.example'])
            ->assertOk()->assertJson(['status' => 'approved']);

        $person = $this->federatedPerson(Partner::query()->findOrFail($id));
        $this->assertSame('active', $person->refresh()->state);

        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/suspend")->assertOk()->assertJson(['status' => 'suspended']);
        $this->assertSame('suspended', $person->refresh()->state);
        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/suspend")->assertStatus(409);

        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/approve", ['issuer' => 'https://home.example'])->assertOk();
        $this->assertSame('active', $person->refresh()->state, 'approving again brings the suspended person back');

        $this->withBearer($token)->deleteJson(self::BASE."/partners/{$id}")->assertNoContent();
        $this->assertSame('ended', $person->refresh()->state);
        $this->withBearer($token)->getJson(self::BASE.'/partners')->assertOk()->assertJsonPath('list', [])->assertJsonMissingPath('partners');
        $this->withBearer($token)->postJson(self::BASE."/partners/{$id}/approve", ['issuer' => 'https://home.example'])->assertNotFound();

        // The address can be added again: a new row, and the old identities do not revive.
        $again = $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => 'https://home.example'])->assertCreated();
        $this->assertNotSame($id, (int) $again->json('id'));
        $this->assertSame('ended', $person->refresh()->state);
    }

    public function test_suspend_and_remove_sign_the_people_out(): void
    {
        $partner = $this->approvedPartner();
        $person = $this->federatedPerson($partner);
        $before = (int) $this->federatedUser($person)->access_token_epoch;
        $token = $this->adminBearerToken();

        $this->withBearer($token)->postJson(self::BASE."/partners/{$partner->id}/suspend")->assertOk();
        $afterSuspend = (int) $this->federatedUser($person)->access_token_epoch;
        $this->assertGreaterThan($before, $afterSuspend);

        $this->withBearer($token)->deleteJson(self::BASE."/partners/{$partner->id}")->assertNoContent();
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
            $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => $address])
                ->assertStatus(422)->assertJson(['code' => $code]);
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
            $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => $address])
                ->assertStatus(422);
            $this->assertSame(0, Partner::query()->count(), $label);
        }
    }

    public function test_addresses_that_are_not_public_https_origins_are_refused_before_any_fetch(): void
    {
        $token = $this->adminBearerToken();
        foreach (['https://home.example/sub', 'ftp://home.example', 'https://user@home.example', 'https://10.0.0.5', 'https://[2001:db8::1]:8443', 'https://intranet', 'https://home.example?x=1', '', 'javascript:alert(1)'] as $address) {
            $response = $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => $address]);
            $this->assertContains($response->status(), [400], $address);
        }
        $this->assertSame([], $this->discovery->requested);
    }

    public function test_manual_registration_keeps_the_secret_encrypted_and_never_returns_it(): void
    {
        $token = $this->adminBearerToken();
        $this->discovery->serve('https://nc.example', FakePartnerDiscovery::documentFor('https://nc.example'));

        $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => 'https://nc.example', 'registration' => 'manual'])->assertStatus(400);
        $response = $this->withBearer($token)->postJson(self::BASE.'/partners', [
            'address' => 'https://nc.example',
            'registration' => 'manual',
            'clientId' => 'client-123',
            'clientSecret' => 's3cret-value',
        ])->assertCreated()->assertJson(['registration' => 'manual', 'clientId' => 'client-123', 'hasClientSecret' => true]);
        $this->assertStringNotContainsString('s3cret-value', (string) $response->getContent());

        $partner = Partner::query()->findOrFail((int) $response->json('id'));
        $this->assertStringNotContainsString('s3cret-value', (string) $partner->client_secret_encrypted);
        $this->assertSame('s3cret-value', $partner->clientSecret());
        $this->assertStringNotContainsString('s3cret-value', (string) $this->withBearer($token)->getJson(self::BASE.'/partners')->getContent());

        // A client id with a metadata-document partner makes no sense.
        $this->discovery->serve('https://home.example', FakePartnerDiscovery::documentFor('https://home.example'));
        $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => 'https://home.example', 'clientId' => 'x'])->assertStatus(400);

        // An undecryptable secret fails that row's secret only, not a list.
        $partner->forceFill(['client_secret_encrypted' => 'not-a-valid-cipher'])->save();
        $this->assertNull($partner->refresh()->clientSecret());
        $this->withBearer($token)->getJson(self::BASE.'/partners')->assertOk();
    }

    public function test_partner_adds_are_rate_limited_per_admin(): void
    {
        $token = $this->adminBearerToken();
        for ($i = 0; $i < 10; $i++) {
            $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => "https://h{$i}.example"])->assertStatus(422);
        }
        $this->withBearer($token)->postJson(self::BASE.'/partners', ['address' => 'https://h99.example'])
            ->assertStatus(429)->assertJson(['code' => 'rate_limited'])->assertHeader('Retry-After');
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
        $this->withBearer($this->adminBearerToken())->postJson(self::BASE."/partners/{$a->id}/suspend")->assertOk();
        $this->assertSame('suspended', $one->refresh()->state);
        $this->assertSame('active', $two->refresh()->state);
        $this->assertSame(FederatedIdentity::ACTIVE, FederatedIdentity::query()->findOrFail($two->id)->state);
    }

    public function test_people_list_shows_identities_and_open_invitations_per_workspace(): void
    {
        $partner = $this->approvedPartner();
        $other = $this->approvedPartner('https://other.example');
        $this->federatedPerson($partner, 'anna', 'sub-anna');
        $this->federatedPerson($other, 'zed', 'sub-zed');
        $token = $this->adminBearerToken();
        $this->withBearer($token)->postJson(self::BASE."/partners/{$partner->id}/invitations", ['username' => 'Bert'])->assertCreated();

        $people = $this->withBearer($token)->getJson(self::BASE."/partners/{$partner->id}/people")->assertOk()->json('list');
        $this->assertCount(2, $people);
        $this->assertSame(['identity', 'invitation'], array_column($people, 'kind'));
        $this->assertSame(['active', 'invited'], array_column($people, 'state'));
        $this->assertSame(['anna@home.example', 'bert@home.example'], array_column($people, 'homeAddress'));
        $this->assertSame('Anna from Home', $people[0]['displayName']);
        $this->assertStringNotContainsString('token', (string) json_encode($people));
        $this->withBearer($token)->getJson(self::BASE.'/partners/99999/people')->assertNotFound();
    }

    public function test_block_and_unblock_an_identity(): void
    {
        $partner = $this->approvedPartner();
        $person = $this->federatedPerson($partner);
        $token = $this->adminBearerToken();
        $epoch = (int) $this->federatedUser($person)->access_token_epoch;

        $this->withBearer($token)->postJson(self::BASE."/identities/{$person->id}/block")->assertOk()->assertJson(['state' => 'blocked']);
        $user = $this->federatedUser($person);
        $this->assertFalse($user->isEnabled(), 'the per-request enabled check stops a blocked person');
        $this->assertGreaterThan($epoch, (int) $user->access_token_epoch);

        // Approving the partner again, or inviting, never lifts a block.
        $this->withBearer($token)->postJson(self::BASE."/partners/{$partner->id}/suspend")->assertOk();
        $this->withBearer($token)->postJson(self::BASE."/partners/{$partner->id}/approve", ['issuer' => $partner->issuer])->assertOk();
        $this->assertSame('blocked', $person->refresh()->state);
        $this->withBearer($token)->postJson(self::BASE."/partners/{$partner->id}/invitations", ['username' => 'anna'])
            ->assertStatus(409)->assertJson(['code' => 'identity_blocked']);

        $this->withBearer($token)->postJson(self::BASE."/identities/{$person->id}/unblock")->assertOk()->assertJson(['state' => 'ended']);
        $this->assertTrue($this->federatedUser($person)->isEnabled());
        $this->withBearer($token)->postJson(self::BASE.'/identities/99999/block')->assertNotFound();
    }
}
