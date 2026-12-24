<?php

declare(strict_types=1);

namespace Tests\Feature\Federation;

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\Support\WgwDatabaseTestCase;

final class FederationMigrationTest extends WgwDatabaseTestCase
{
    public function test_federation_tables_exist_and_start_empty(): void
    {
        foreach (['partners', 'federated_identities', 'federation_invites'] as $table) {
            $this->assertTrue(Schema::connection('wgw')->hasTable($table), $table);
            $this->assertSame(0, DB::connection('wgw')->table($table)->count(), $table.' is empty on a new install');
        }
    }

    public function test_existing_users_default_to_local(): void
    {
        $this->seedWgwUser('bob');
        // A row written the way every older code path writes it: no origin given.
        DB::connection('wgw')->table('users')->insert(['username' => 'old', 'digesta1' => '', 'digest' => 'x']);

        foreach (['bob', 'old'] as $name) {
            $user = User::query()->where('username', $name)->firstOrFail();
            $this->assertSame('local', $user->origin);
            $this->assertFalse($user->isFederated());
        }
    }

    public function test_migrations_can_run_twice(): void
    {
        $paths = [
            database_path('migrations/wgw/2026_12_06_001060_wgw_create_federation_host_tables.php'),
            database_path('migrations/wgw/2026_12_06_001061_wgw_add_users_origin.php'),
        ];
        foreach ($paths as $path) {
            $migration = require $path;
            $migration->up();
        }

        $this->assertTrue(Schema::connection('wgw')->hasColumn('users', 'origin'));
    }
}
