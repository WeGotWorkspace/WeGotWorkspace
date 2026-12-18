<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Carbon;

/**
 * One Google Workspace move (Epic #2930): the admin's choices and the overall state.
 *
 * @property int $id
 * @property string $status running|done|cancelled
 * @property int $pass 1 = first move, 2+ = delta pass on switch-over day
 * @property string $started_by
 * @property array<string, mixed> $options
 * @property Carbon|null $started_at
 * @property Carbon|null $finished_at
 */
final class GoogleMigrationRun extends Model
{
    use UsesWgwConnection;

    protected $table = 'google_migration_runs';

    /** @var list<string> */
    protected $fillable = ['status', 'pass', 'started_by', 'options', 'started_at', 'finished_at'];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return ['options' => 'array', 'pass' => 'integer', 'started_at' => 'datetime', 'finished_at' => 'datetime'];
    }

    /** @return HasMany<GoogleMigrationJob, $this> */
    public function jobs(): HasMany
    {
        return $this->hasMany(GoogleMigrationJob::class, 'run_id');
    }
}
