<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * One change of the admin security policy (#3049). `actor` is the admin's
 * username, or `cli` for `php artisan wgw:security-policy`.
 *
 * @property int $id
 * @property string $actor
 * @property string $setting
 * @property string|null $old_value
 * @property string $new_value
 * @property Carbon $created_at
 */
final class SecurityPolicyChange extends Model
{
    use UsesWgwConnection;

    public const string ACTOR_CLI = 'cli';

    protected $table = 'security_policy_changes';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = ['actor', 'setting', 'old_value', 'new_value', 'created_at'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['created_at' => 'datetime'];
    }
}
