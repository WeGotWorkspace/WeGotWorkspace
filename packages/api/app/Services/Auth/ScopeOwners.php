<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\Principal;
use App\Services\Teams\TeamColleagues;

/**
 * Whose things an app password may reach (#2511): the person's own (`personal`) or one
 * of their Teams' (`group-{slug}`).
 */
final class ScopeOwners
{
    public function __construct(private readonly TeamColleagues $colleagues) {}

    /**
     * A known owner the person can still reach: their own, or a Team they are in.
     */
    public function reaches(string $username, string $owner): bool
    {
        if ($owner === AppPasswordScope::PERSONAL) {
            return true;
        }
        $slug = $this->teamSlug($owner);

        return $slug !== null && $this->colleagues->isOwnTeam(strtolower(trim($username)), $slug);
    }

    /**
     * The owner as the person reads it: Personal, or the Team's name.
     */
    public function name(string $owner): ?string
    {
        if ($owner === AppPasswordScope::PERSONAL) {
            return 'Personal';
        }
        $slug = $this->teamSlug($owner);
        if ($slug === null) {
            return null;
        }
        $name = Principal::query()->where('uri', 'principals/groups/'.$slug)->value('displayname');

        return is_string($name) && $name !== '' ? $name : $slug;
    }

    private function teamSlug(string $owner): ?string
    {
        if (preg_match('#^group-([A-Za-z0-9._-]{1,190})$#', $owner, $matches) !== 1) {
            return null;
        }

        return $matches[1];
    }
}
