<?php

declare(strict_types=1);

namespace Tests\Unit\Oidc;

use App\Services\Oidc\OidcJwk;
use PHPUnit\Framework\TestCase;
use Tests\Support\FakesOidcProvider;

final class OidcJwkTest extends TestCase
{
    use FakesOidcProvider;

    public function test_rsa_and_ec_keys_become_the_same_pem_the_issuer_has(): void
    {
        $rsa = $this->rsaKey();
        $ec = $this->ecKey();

        $this->assertSame($rsa['pem'], OidcJwk::parse($rsa['jwk'])['pem'] ?? null);
        $this->assertSame($ec['pem'], OidcJwk::parse($ec['jwk'])['pem'] ?? null);
    }

    public function test_unsafe_or_unsupported_keys_are_dropped(): void
    {
        $rsa = $this->rsaKey()['jwk'];
        $ec = $this->ecKey()['jwk'];

        $this->assertNull(OidcJwk::parse(['kid' => ''] + $rsa), 'empty kid');
        $this->assertNull(OidcJwk::parse(['kid' => null] + $rsa));
        $this->assertNull(OidcJwk::parse(['use' => 'enc'] + $rsa));
        $this->assertNull(OidcJwk::parse(['kty' => 'oct', 'k' => 'c2VjcmV0', 'kid' => 'x']));
        $this->assertNull(OidcJwk::parse(['crv' => 'P-384'] + $ec));
        $this->assertNull(OidcJwk::parse(['x' => $this->b64u(str_repeat("\1", 32)), 'y' => $this->b64u(str_repeat("\2", 32))] + $ec), 'point not on the curve');
        $this->assertNull(OidcJwk::parse(['x' => $this->b64u('short')] + $ec));

        $small = openssl_pkey_get_details(openssl_pkey_new(['private_key_bits' => 1024]));
        $this->assertNull(OidcJwk::parse([
            'kty' => 'RSA', 'kid' => 'small',
            'n' => $this->b64u($small['rsa']['n']), 'e' => $this->b64u($small['rsa']['e']),
        ]), 'RSA under 2048 bits');
    }
}
