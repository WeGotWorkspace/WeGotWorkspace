<?php

declare(strict_types=1);

namespace Tests\Feature\Oidc;

use App\Services\Oidc\OidcFlowCookie;
use Illuminate\Support\Facades\Http;
use Tests\Support\WgwDatabaseTestCase;

/**
 * T10: the callback limit keys on the client address, never on input a caller
 * can make up, and it runs before any lookup or outbound request.
 */
final class OidcRateLimitTest extends WgwDatabaseTestCase
{
    private function hit(string $state, string $ip = '198.51.100.7'): int
    {
        return $this->call('GET', '/api/v1/oidc/callback', ['state' => $state, 'code' => 'x'], [OidcFlowCookie::NAME => str_repeat('a', 43)], [], ['REMOTE_ADDR' => $ip])->getStatusCode();
    }

    public function test_made_up_state_values_do_not_mint_new_limit_keys(): void
    {
        Http::fake();

        for ($i = 0; $i < 30; $i++) {
            $this->assertSame(400, $this->hit('state-'.$i));
        }
        // Thirty-first call with yet another state: the same address key.
        $this->assertSame(429, $this->hit('state-fresh'));
        $this->assertSame(429, $this->hit(bin2hex(random_bytes(16))));
        Http::assertNothingSent();
    }

    public function test_another_address_is_not_affected(): void
    {
        for ($i = 0; $i < 31; $i++) {
            $this->hit('s'.$i);
        }

        $this->assertSame(429, $this->hit('x'));
        $this->assertSame(400, $this->hit('x', '198.51.100.8'));
    }

    public function test_the_refusal_is_a_plain_429_with_retry_after(): void
    {
        for ($i = 0; $i < 30; $i++) {
            $this->hit('s'.$i);
        }

        $response = $this->call('GET', '/api/v1/oidc/callback', [], [], [], ['REMOTE_ADDR' => '198.51.100.7']);

        $response->assertStatus(429);
        $response->assertJson(['code' => 'rate_limited']);
        $this->assertNotNull($response->headers->get('Retry-After'));
    }
}
