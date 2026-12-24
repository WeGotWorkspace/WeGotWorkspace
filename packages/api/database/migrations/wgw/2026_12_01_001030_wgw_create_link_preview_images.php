<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Outside link preview images and site icons (#2492). `id` is the hex SHA-256
 * of the bytes and names the file under `link-preview-images/` on the data
 * disk. `bytes` feeds the 1 GB cap that every write checks; `last_used_at`
 * picks what the daily prune removes. `embedded_at` is set once a sent
 * message embeds the image: the cap evicts images no message uses first.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('link_preview_images')) {
            return;
        }

        $this->wgw()->create('link_preview_images', function (Blueprint $table): void {
            $table->string('id', 64)->primary();
            $table->unsignedInteger('bytes');
            $table->string('mime', 32);
            $table->unsignedSmallInteger('width');
            $table->unsignedSmallInteger('height');
            $table->timestamp('last_used_at', 6)->index('idx_link_preview_images_last_used');
            $table->timestamp('embedded_at', 6)->nullable();
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('link_preview_images');
    }
};
