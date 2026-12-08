<?php

declare(strict_types=1);

namespace Tests\Unit\Federation;

use App\Services\Federation\Host\FederatedUsername;
use Tests\Support\WgwDatabaseTestCase;

final class FederatedUsernameTest extends WgwDatabaseTestCase
{
    public function test_generated_names_are_reserved_unique_and_follow_the_rule(): void
    {
        $seen = [];
        for ($i = 0; $i < 50; $i++) {
            $name = FederatedUsername::generate();
            $this->assertMatchesRegularExpression('/^fed-[a-z2-7]{16}$/', $name);
            $this->assertTrue(FederatedUsername::isReserved($name));
            $this->assertTrue(FederatedUsername::followsRule($name));
            $seen[$name] = true;
        }
        $this->assertCount(50, $seen);
    }

    public function test_reserved_check_ignores_case_and_padding(): void
    {
        foreach (['fed-x', 'FED-x', ' fed-x ', 'fed-'] as $name) {
            $this->assertTrue(FederatedUsername::isReserved($name), $name);
        }
        foreach (['fedora', 'a-fed-x', 'fed_x', 'federated'] as $name) {
            $this->assertFalse(FederatedUsername::isReserved($name), $name);
        }
    }

    public function test_the_rule_matches_the_local_username_rule(): void
    {
        foreach (['anna', 'a1', 'a_b-c', str_repeat('a', 63)] as $ok) {
            $this->assertTrue(FederatedUsername::followsRule($ok), $ok);
        }
        foreach (['', 'a', '-a', '_a', 'A', 'a b', 'a@b', 'a.b', str_repeat('a', 64), "a\n"] as $bad) {
            $this->assertFalse(FederatedUsername::followsRule($bad), json_encode($bad));
        }
    }
}
