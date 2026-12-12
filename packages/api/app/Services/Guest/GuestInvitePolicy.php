<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\ApiHttpException;
use App\Services\Drive\DriveShareAccess;
use App\Services\Teams\TeamRoles;

/**
 * Who may invite a person from outside to a Drive item, and with which access (Epic #2840):
 * the owner of a personal item, a team admin of the Team that owns a Team item, and never
 * `full` (re-share). Every way to create an email grant asks this first.
 */
final class GuestInvitePolicy
{
    public function __construct(private TeamRoles $roles) {}

    public function assertMayInvite(string $caller, string $sharePath, string $access): void
    {
        $this->assertAccess($access);
        $segments = explode('/', ltrim($sharePath, '/'));
        if (($segments[0] ?? '') === 'groups' && ! $this->roles->isTeamAdmin($caller, (string) ($segments[1] ?? ''))) {
            throw new ApiHttpException(403, 'Only a team admin can invite people from outside to a Team item.', 'team_admin_only');
        }
    }

    public function assertAccess(string $access): void
    {
        if ($access === DriveShareAccess::FULL) {
            throw new ApiHttpException(400, 'People from outside get view, comment or edit access, never full.', 'bad_request');
        }
    }
}
