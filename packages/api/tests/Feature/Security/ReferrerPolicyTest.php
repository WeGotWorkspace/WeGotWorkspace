<?php

declare(strict_types=1);

namespace Tests\Feature\Security;

use Tests\Support\WgwDatabaseTestCase;

/**
 * WgwSecurityHeaders sets a default Referrer-Policy and only leaves a policy
 * alone that the route set itself. Today only the OIDC callback does (its URL
 * carries an authorization code).
 */
final class ReferrerPolicyTest extends WgwDatabaseTestCase
{
    public function test_a_response_without_its_own_policy_gets_the_default(): void
    {
        $this->getJson('/api/v1/health')
            ->assertHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    }

    public function test_the_oidc_callback_keeps_no_referrer(): void
    {
        $this->get('/api/v1/oidc/callback')
            ->assertHeader('Referrer-Policy', 'no-referrer');
    }
}
