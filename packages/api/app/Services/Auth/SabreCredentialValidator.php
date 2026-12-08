<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\User;
use Illuminate\Support\Facades\DB;
use Sabre\DAV\Auth\Backend\PDOBasicAuth;

final class SabreCredentialValidator
{
    public function __construct(private UserEnabledGuard $enabled) {}

    public function validate(string $username, string $password, string $realm): bool
    {
        // A person from another workspace has no local password (Epic #2569): whatever is
        // stored, no password verifies for them.
        if (User::query()->where('username', strtolower(trim($username)))->where('origin', User::ORIGIN_FEDERATED)->exists()) {
            return false;
        }

        $auth = new PDOBasicAuth(DB::connection('wgw')->getPdo(), ['digestColumn' => 'digest']);
        $auth->setRealm($realm);
        if (! $auth->validateUserPass($username, $password)) {
            return false;
        }

        return $this->enabled->isEnabled($username);
    }
}
