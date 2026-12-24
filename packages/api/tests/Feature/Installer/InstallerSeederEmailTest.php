<?php

declare(strict_types=1);

namespace Tests\Feature\Installer;

use App\Models\Principal;
use App\Models\User;
use App\Services\Identity\PrincipalEmailGuard;
use App\Services\Installer\InstallerSeeder;
use Tests\Support\WgwDatabaseTestCase;

final class InstallerSeederEmailTest extends WgwDatabaseTestCase
{
    public function test_email_index_rejection_leaves_no_user_behind(): void
    {
        $seeder = app(InstallerSeeder::class);
        $seeder->seed('first-user', 'longpassword', 'First', 'shared@example.test', false, false);

        try {
            $seeder->seed('second-user', 'longpassword', 'Second', 'Shared@Example.test', false, false);
            $this->fail('Expected the taken address to be refused.');
        } catch (\InvalidArgumentException $e) {
            $this->assertSame(PrincipalEmailGuard::IN_USE_MESSAGE, $e->getMessage());
        }

        $this->assertFalse(User::query()->where('username', 'second-user')->exists());
        $this->assertFalse(Principal::query()->where('uri', 'principals/second-user')->exists());
        $this->assertSame(1, Principal::query()->where('email', 'shared@example.test')->count());
    }
}
