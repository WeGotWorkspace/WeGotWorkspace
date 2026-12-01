<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Support\Net\PublicIp;
use PHPUnit\Framework\TestCase;

final class PublicIpTest extends TestCase
{
    public function test_mapped_private_and_loopback_addresses_are_not_public(): void
    {
        foreach ([
            '::ffff:127.0.0.1',
            '::ffff:a9fe:a9fe',
            '::127.0.0.1',
            '10.0.0.1',
            '169.254.169.254',
            '::1',
        ] as $ip) {
            $this->assertFalse(PublicIp::isPublic($ip), $ip);
        }
    }

    public function test_global_unicast_addresses_are_public(): void
    {
        $this->assertTrue(PublicIp::isPublic('8.8.8.8'));
        $this->assertTrue(PublicIp::isPublic('2001:4860:4860::8888'));
        $this->assertTrue(PublicIp::isPublic('2a00:1450:4001::200e'));
    }

    public function test_mapped_public_ipv4_stays_public(): void
    {
        $this->assertTrue(PublicIp::isPublic('::ffff:8.8.8.8'));
        $this->assertTrue(PublicIp::isPublic('[::ffff:808:808]'));
    }

    public function test_ipv6_forms_that_embed_or_tunnel_ipv4_are_not_public(): void
    {
        foreach ([
            'nat64 well-known, loopback inside' => '64:ff9b::7f00:1',
            'nat64 well-known, public inside' => '64:ff9b::8.8.8.8',
            'nat64 local-use' => '64:ff9b:1::a00:1',
            'ipv4-compatible, hex' => '::7f00:1',
            'ipv4-compatible, public inside' => '::8.8.8.8',
            'ipv4-translated' => '::ffff:0:7f00:1',
            'ipv4-translated, dotted' => '::ffff:0:10.0.0.1',
            'teredo' => '2001:0:4136:e378:8000:63bf:3fff:fdd2',
            '6to4' => '2002:7f00:1::1',
            '6to4, public inside' => '2002:808:808::1',
            'site-local' => 'fec0::1',
            'site-local, upper end' => 'feff::1',
            'mapped private, hex' => '::ffff:a00:1',
            'unspecified' => '::',
        ] as $name => $ip) {
            $this->assertFalse(PublicIp::isPublic($ip), $name.': '.$ip);
        }
    }

    public function test_garbage_is_not_public(): void
    {
        $this->assertFalse(PublicIp::isPublic('not-an-ip'));
        $this->assertFalse(PublicIp::isPublic(''));
    }
}
