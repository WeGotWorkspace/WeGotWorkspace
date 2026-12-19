<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One person (or shared drive) and one data type within a Google move (Epic #2930).
 *
 * @property int $id
 * @property int $run_id
 * @property string $google_email
 * @property string $username WGW account, or the Team slug for a shared drive
 * @property string $type calendar|contacts|tasks|keep|drive|shared_drive
 * @property string $target shared drive id, or ''
 * @property string $status pending|running|done|failed
 * @property array<string, mixed>|null $cursor
 * @property array<string, int>|null $counts
 * @property list<array{item: string, reason: string}>|null $losses
 * @property string|null $error
 */
final class GoogleMigrationJob extends Model
{
    use UsesWgwConnection;

    protected $table = 'google_migration_jobs';

    /** @var list<string> */
    protected $fillable = ['run_id', 'google_email', 'username', 'type', 'target', 'status', 'cursor', 'counts', 'losses', 'error'];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return ['cursor' => 'array', 'counts' => 'array', 'losses' => 'array'];
    }
}
