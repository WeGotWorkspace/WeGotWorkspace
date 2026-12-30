<?php

declare(strict_types=1);

namespace App\Services\Drive;

use App\Models\Principal;
use App\Services\Auth\AdminRoleResolver;

/**
 * Who the signed-in user is to Drive: display name, role and the two roots. The JMAP
 * Session carries it as the drive-context account capability (#3222).
 */
final class DriveUserContext
{
    /** @var list<string> */
    public const ROOTS = ['/users', '/groups'];

    public function __construct(private readonly AdminRoleResolver $adminRoles) {}

    /**
     * @return array{username: string, name: string, role: string, roots: list<string>}
     */
    public function for(string $username): array
    {
        $principal = Principal::query()->where('uri', 'principals/'.$username)->first();

        return [
            'username' => $username,
            'name' => (string) ($principal?->displayname ?: $username),
            'role' => $this->adminRoles->isAdmin($username) ? 'admin' : 'user',
            'roots' => self::ROOTS,
        ];
    }
}
