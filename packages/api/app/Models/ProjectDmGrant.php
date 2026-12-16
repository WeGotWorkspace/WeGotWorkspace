<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * Opens a member's DM collection to one Project collaborator (Epic #2841).
 *
 * @property int $id also the grant version
 * @property int $calendar_id the DM collection
 * @property string $owner_username the Team member who owns it
 * @property string $username the collaborator
 * @property Carbon|null $created_at
 */
final class ProjectDmGrant extends Model
{
    use UsesWgwConnection;

    protected $table = 'project_dm_grants';

    public const UPDATED_AT = null;

    /** @var list<string> */
    protected $fillable = ['calendar_id', 'owner_username', 'username'];
}
