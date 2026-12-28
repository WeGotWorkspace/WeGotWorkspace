<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Carbon;

/**
 * A FileShare state handed to a client, with the share versions it covers (#3223), so
 * FileShare/changes can diff against it. Columns on the wgw table.
 *
 * @property int $id
 * @property string $username
 * @property string $state
 * @property string $versions
 * @property Carbon|null $created_at
 */
final class JmapFileShareState extends Model
{
    use UsesWgwConnection;

    protected $table = 'jmap_file_share_states';

    public $timestamps = false;

    protected $fillable = ['username', 'state', 'versions', 'created_at'];
}
