<?php

declare(strict_types=1);

namespace App\Models;

use App\Models\Concerns\UsesWgwConnection;
use Illuminate\Database\Eloquent\Model;

/**
 * One state of an account-security type that was handed to a client (#3229):
 * the digest of every record at that moment, so `/changes` can diff against it.
 *
 * @property int $id
 * @property string $username
 * @property string $type
 * @property string $state
 * @property string $objects JSON map of record id to record digest
 * @property int $created_at unix seconds
 */
final class AccountSecurityState extends Model
{
    use UsesWgwConnection;

    protected $table = 'account_security_states';

    public $timestamps = false;

    /** @var list<string> */
    protected $fillable = ['username', 'type', 'state', 'objects', 'created_at'];
}
