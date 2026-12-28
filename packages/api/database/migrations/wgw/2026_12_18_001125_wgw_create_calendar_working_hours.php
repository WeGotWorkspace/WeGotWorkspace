<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Working hours per person (#2933). No row means off with the default days.
 * `days` is a JSON list of `{day, start, end}`; `updated_at` feeds the
 * person's availability settings stamp.
 */
return new class extends WgwMigration
{
    public function up(): void
    {
        if ($this->wgwHasTable('calendar_working_hours')) {
            return;
        }

        $this->wgw()->create('calendar_working_hours', function (Blueprint $table): void {
            $table->string('principal_uri', 255)->primary();
            $table->boolean('enabled')->default(false);
            $table->string('time_zone', 64)->nullable();
            $table->text('days');
            $table->timestamp('updated_at', 6);
        });
    }

    public function down(): void
    {
        $this->wgw()->dropIfExists('calendar_working_hours');
    }
};
