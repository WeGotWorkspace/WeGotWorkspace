<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Models\OidcFlow;
use App\Services\Oidc\OidcClient;
use App\Services\Oidc\OidcFlowStore;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T6: a flow is used once, and only within ten minutes.
 */
final class OidcFlowStoreTest extends WgwDatabaseTestCase
{
    private function begin(): array
    {
        return app(OidcFlowStore::class)->begin(
            'test',
            'https://home.example.test',
            new OidcClient('https://host.example.test/client.json'),
            'https://host.example.test/api/v1/oidc/callback',
            ['invitation' => 7],
            null,
        );
    }

    public function test_second_use_fails(): void
    {
        $started = $this->begin();
        $store = app(OidcFlowStore::class);

        $first = $store->consume($started['flowId']);
        $this->assertInstanceOf(OidcFlow::class, $first);
        $this->assertNull($store->consume($started['flowId']));
        $this->assertNull($store->consume($started['flowId']));
    }

    public function test_a_flow_expires_after_ten_minutes(): void
    {
        $started = $this->begin();

        $this->travel(601)->seconds();

        $this->assertNull(app(OidcFlowStore::class)->consume($started['flowId']));
    }

    public function test_a_flow_just_inside_its_life_still_works(): void
    {
        $started = $this->begin();

        $this->travel(599)->seconds();

        $this->assertInstanceOf(OidcFlow::class, app(OidcFlowStore::class)->consume($started['flowId']));
    }

    public function test_unknown_and_malformed_ids_find_nothing(): void
    {
        $this->begin();
        $store = app(OidcFlowStore::class);

        $this->assertNull($store->consume(''));
        $this->assertNull($store->consume('short'));
        $this->assertNull($store->consume(str_repeat('a', 43)));
        $this->assertNull($store->consume(str_repeat('a', 44)));
        $this->assertNull($store->consume("' OR 1=1 --"));
    }

    public function test_only_the_hash_of_the_flow_id_and_encrypted_secrets_are_stored(): void
    {
        $started = $this->begin();
        $row = OidcFlow::query()->firstOrFail();

        $this->assertSame(hash('sha256', $started['flowId']), $row->flow_hash);
        $raw = json_encode($row->getAttributes());
        $this->assertStringNotContainsString($started['flowId'], $raw);
        $this->assertStringNotContainsString('invitation', $raw, 'context is encrypted');
        $this->assertSame(['invitation' => 7], app(OidcFlowStore::class)->context($row));
        $this->assertSame(
            rtrim(strtr(base64_encode(hash('sha256', app(OidcFlowStore::class)->verifier($row), true)), '+/', '-_'), '='),
            $started['codeChallenge'],
        );
        $this->assertSame(600, $row->created_at->diffInSeconds($row->expires_at, true) | 0);
    }

    public function test_each_flow_has_its_own_secrets(): void
    {
        $a = $this->begin();
        $b = $this->begin();

        $this->assertNotSame($a['flowId'], $b['flowId']);
        $this->assertNotSame($a['flow']->state, $b['flow']->state);
        $this->assertNotSame($a['flow']->nonce, $b['flow']->nonce);
        $this->assertNotSame($a['codeChallenge'], $b['codeChallenge']);
    }
}
