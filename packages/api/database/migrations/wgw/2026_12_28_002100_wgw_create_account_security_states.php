<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * States of the account-security JMAP types (#3229) that a client was given:
 * per user and type, the digest of each record at that state. `/changes`
 * diffs the current records against it. Rows older than 30 days are pruned
 * when a new one is written; a state older than that answers
 * cannotCalculateChanges and the client reads the list again.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('account_security_states')) {
            return;
        }
        $this->wgw()->create('account_security_states', function (Blueprint $table): void {
            $table->id();
            $table->string('username', 191);
            $table->string('type', 32);
            $table->string('state', 32);
            $table->text('objects');
            $table->unsignedBigInteger('created_at');
            $table->unique(['username', 'type', 'state']);
            $table->index(['username', 'type', 'created_at']);
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('account_security_states');
    }
};
