<?php

declare(strict_types=1);

namespace Tests\Feature\Auth;

use App\Models\Principal;
use App\Services\Identity\UniqueEmailEnforcer;
use App\Services\Installer\WgwSchemaMigrator;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\QueryException;
use Illuminate\Log\Events\MessageLogged;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk A: the unique index, and resolving duplicates by role without halting an upgrade. */
final class EmailUniqueMigrationTest extends WgwDatabaseTestCase
{
    private const MIGRATION = 'database/migrations/wgw/2026_12_01_001040_wgw_unique_principal_email.php';

    private const INDEX = 'uniq_principals_email';

    protected function setUp(): void
    {
        parent::setUp();
        // The instance before the migration: no index, so duplicates can exist.
        $this->migration()->down();
        $this->assertFalse($this->hasIndex());
    }

    protected function tearDown(): void
    {
        // MySQL ends the test transaction at ALTER TABLE, so leave the schema as found.
        if (! $this->hasIndex()) {
            (new UniqueEmailEnforcer)->enforce();
        }
        parent::tearDown();
    }

    /** @var list<string> */
    private array $warnings = [];

    private function captureWarnings(): void
    {
        Log::listen(function (MessageLogged $event): void {
            if ($event->level === 'warning') {
                $this->warnings[] = $event->message;
            }
        });
    }

    private function migration(): Migration
    {
        /** @var Migration */
        return require base_path(self::MIGRATION);
    }

    private function hasIndex(): bool
    {
        return Schema::connection('wgw')->hasIndex('principals', self::INDEX);
    }

    private function seedWith(string $username, ?string $email, bool $admin = false): void
    {
        $this->seedWgwUser($username, email: $email);
        if ($admin) {
            $this->grantAdminRole($username);
        }
    }

    private function email(string $username): ?string
    {
        return Principal::forUsername($username)?->email;
    }

    public function test_migration_adds_the_unique_index(): void
    {
        $this->seedWith('alice', 'alice@example.test');

        $this->migration()->up();

        $this->assertTrue($this->hasIndex());
        $this->expectException(QueryException::class);
        Principal::factory()->forUsername('twin', null, 'alice@example.test')->create();
    }

    public function test_migration_normalizes_every_row(): void
    {
        $this->seedWith('alice', '  Alice@Example.TEST ');
        $this->seedWith('bob', '');
        $this->seedWith('carol', '   ');

        $this->migration()->up();

        $this->assertSame('alice@example.test', $this->email('alice'));
        $this->assertNull($this->email('bob'));
        $this->assertNull($this->email('carol'));
    }

    public function test_case_variants_count_as_duplicates(): void
    {
        $this->seedWith('alice', 'Shared@Example.test');
        $this->seedWith('bob', 'shared@example.test');

        $cleared = $this->enforce()['cleared'];

        $this->assertSame('shared@example.test', $this->email('alice'));
        $this->assertNull($this->email('bob'));
        $this->assertSame([['username' => 'bob', 'email' => 'shared@example.test']], $cleared);
    }

    public function test_org_admin_beats_team_admin_and_member(): void
    {
        $this->seedWith('member', 'shared@example.test');
        $this->seedWith('teamadmin', 'shared@example.test');
        $this->seedWith('orgadmin', 'shared@example.test', admin: true);
        $this->seedSharedTeam('design', 'teamadmin', 'member');
        $this->appointTeamAdmin('design', 'teamadmin');

        $this->migration()->up();

        $this->assertSame('shared@example.test', $this->email('orgadmin'));
        $this->assertNull($this->email('teamadmin'));
        $this->assertNull($this->email('member'));
    }

    public function test_team_admin_beats_member(): void
    {
        // The member has the lower users.id, so only the role can explain the result.
        $this->seedWith('member', 'shared@example.test');
        $this->seedWith('teamadmin', 'shared@example.test');
        $this->seedSharedTeam('design', 'teamadmin', 'member');
        $this->appointTeamAdmin('design', 'teamadmin');

        $this->migration()->up();

        $this->assertSame('shared@example.test', $this->email('teamadmin'));
        $this->assertNull($this->email('member'));
    }

    public function test_equal_roles_go_to_the_lowest_user_id(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->seedWith('second', 'shared@example.test');
        $this->seedWith('third', 'shared@example.test');

        $this->migration()->up();

        $this->assertSame('shared@example.test', $this->email('first'));
        $this->assertNull($this->email('second'));
        $this->assertNull($this->email('third'));
        $this->assertTrue($this->hasIndex());
    }

    public function test_cleared_addresses_are_logged_with_the_username(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->seedWith('second', 'shared@example.test');

        $this->captureWarnings();
        $this->migration()->up();

        $this->assertCount(1, $this->warnings);
        $this->assertStringContainsString('second', $this->warnings[0]);
        $this->assertStringContainsString('shared@example.test', $this->warnings[0]);
    }

    public function test_unrelated_addresses_are_untouched(): void
    {
        $this->seedWith('first', 'one@example.test');
        $this->seedWith('second', 'two@example.test');
        $this->seedWith('third', null);

        $result = $this->enforce();

        $this->assertSame([], $result['cleared']);
        $this->assertSame('one@example.test', $this->email('first'));
        $this->assertSame('two@example.test', $this->email('second'));
    }

    public function test_duplicates_and_index_failure_leave_index_off_and_do_not_throw(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->seedWith('second', 'shared@example.test');
        $this->app->bind(UniqueEmailEnforcer::class, fn () => new class extends UniqueEmailEnforcer
        {
            protected function createIndex(): void
            {
                throw new \RuntimeException('simulated: a concurrent write slipped a duplicate in');
            }
        });

        $this->captureWarnings();
        $this->migration()->up();

        $this->assertFalse($this->hasIndex());
        // The duplicates were still resolved.
        $this->assertNull($this->email('second'));
        $this->assertNotEmpty(array_filter($this->warnings, fn (string $m): bool => str_contains($m, self::INDEX)));
    }

    public function test_schema_migrator_retries_the_index_and_never_throws_on_duplicates(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->seedWith('second', 'shared@example.test');

        app(WgwSchemaMigrator::class)->migrate();

        $this->assertTrue($this->hasIndex());
        $this->assertNull($this->email('second'));
    }

    public function test_schema_migrator_swallows_a_failing_enforcer(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->app->bind(UniqueEmailEnforcer::class, fn () => new class extends UniqueEmailEnforcer
        {
            public function enforce(): array
            {
                throw new \RuntimeException('boom');
            }
        });

        app(WgwSchemaMigrator::class)->migrate();

        $this->assertFalse($this->hasIndex());
    }

    public function test_artisan_command_prints_every_cleared_address(): void
    {
        $this->seedWith('first', 'shared@example.test');
        $this->seedWith('second', 'shared@example.test');

        $this->assertSame(0, Artisan::call('wgw:email:enforce-unique'));
        $output = Artisan::output();

        $this->assertStringContainsString('second', $output);
        $this->assertStringContainsString('shared@example.test', $output);
        $this->assertTrue($this->hasIndex());
    }

    public function test_artisan_command_with_nothing_to_clear_just_adds_the_index(): void
    {
        $this->seedWith('first', 'one@example.test');

        $this->assertSame(0, Artisan::call('wgw:email:enforce-unique'));

        $this->assertTrue($this->hasIndex());
        $this->assertStringContainsString('No addresses', Artisan::output());
    }

    /**
     * @return array{cleared: list<array{username: string, email: string}>, indexed: bool}
     */
    private function enforce(): array
    {
        return app(UniqueEmailEnforcer::class)->enforce();
    }
}
