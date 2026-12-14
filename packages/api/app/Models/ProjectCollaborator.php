<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use App\Services\Projects\ProjectCollaborators;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * An external person added to one Project (Epic #2841). Written only by
 * {@see ProjectCollaborators}.
 *
 * @property int $id also the grant version: a re-added collaborator gets a new id
 * @property string $project_id
 * @property string $username a `gst-` or `fed-` user
 * @property string $added_by the team admin who added them
 * @property Carbon|null $added_at
 */
final class ProjectCollaborator extends Model
{
    use UsesWgwConnection;

    protected $table = 'project_collaborators';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = ['project_id', 'username', 'added_by', 'added_at'];

    /** @return array<string, string> */
    protected function casts(): array
    {
        return ['added_at' => 'datetime'];
    }
}
