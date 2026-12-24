<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * The admin security policy (#3049): every change with who and when, and per
 * user how often they skipped the two-factor setup step during the grace period.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('security_policy_changes')) {
            $this->wgw()->create('security_policy_changes', function (Blueprint $table): void {
                $table->id();
                $table->string('actor', 255);
                $table->string('setting', 64);
                $table->string('old_value', 64)->nullable();
                $table->string('new_value', 64);
                $table->timestamp('created_at');
                $table->index('created_at');
            });
        }

        if ($this->wgwHasTable('users') && ! $this->wgwHasColumn('users', 'mfa_setup_skips')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->unsignedInteger('mfa_setup_skips')->default(0);
                $table->timestamp('mfa_setup_skipped_at')->nullable();
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('security_policy_changes');

        if ($this->wgwHasTable('users') && $this->wgwHasColumn('users', 'mfa_setup_skips')) {
            $this->wgw()->table('users', function (Blueprint $table): void {
                $table->dropColumn(['mfa_setup_skips', 'mfa_setup_skipped_at']);
            });
        }
    }
};
