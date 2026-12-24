<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Senders whose remote images a user always loads (#401): "Always from this sender" in a
 * message. Per user, across all the mailboxes they read; the address is stored lower-case.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if (! $this->wgwHasTable('mail_image_senders')) {
            $this->wgw()->create('mail_image_senders', function (Blueprint $table): void {
                $table->id();
                $table->string('username', 255);
                $table->string('address', 255);
                $table->unsignedBigInteger('created_at');
                $table->unique(['username', 'address']);
            });
        }
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('mail_image_senders');
    }
};
