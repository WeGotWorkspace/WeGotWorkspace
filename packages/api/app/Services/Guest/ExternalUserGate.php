<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\ApiHttpException;
use App\Models\User;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Jmap\JmapCapabilities;

/**
 * The one answer to "may this user reach this surface?" for external users (Epic #2840).
 *
 * The predicate is `users.origin = guest`, per user. Federated users are not external here:
 * #2841 limits what a collaborator grant opens per resource, never per user. An external user
 * reaches what grants give them (Drive shares, collab) and nothing personal: no own calendars,
 * task lists, notebooks, address books or chat channels, no personal Drive root or quota, no
 * Mail, DMs, app passwords, DAV, admin or Team-admin surfaces, Team or Project creation, MCP or
 * AI connectors, and no member directory or pickers. The route list is pinned by
 * `ExternalRouteInventoryTest`.
 */
final class ExternalUserGate
{
    /**
     * JMAP capabilities an external user's Session leaves out, and `using` refuses. Quota is the
     * personal Drive quota (row 2 of the gate); a guest has no Drive of their own.
     */
    public const EXCLUDED_JMAP_CAPABILITIES = [
        JmapCapabilities::MAIL,
        JmapCapabilities::MAIL_IETF,
        JmapCapabilities::SUBMISSION,
        JmapCapabilities::CONTACTS,
        JmapCapabilities::AVAILABILITY,
        JmapCapabilities::QUOTA,
    ];

    /** @var array<string, bool> */
    private array $external = [];

    public function __construct(private readonly AdminRoleResolver $admins) {}

    public function isExternal(string $username): bool
    {
        $username = strtolower(trim($username));
        if ($username === '' || str_starts_with($username, 'share:')) {
            return false;
        }

        return $this->external[$username] ??= User::query()
            ->where('username', $username)
            ->where('origin', User::ORIGIN_GUEST)
            ->exists();
    }

    /** Refuses an external user with 403. */
    public function assertNotExternal(string $username, string $surface = 'this'): void
    {
        if ($this->isExternal($username)) {
            throw new ApiHttpException(403, 'Invited guests cannot use '.$surface.'.', 'forbidden');
        }
    }

    /**
     * Refuses an external user creating a collection of their own: a calendar, task list,
     * notebook, address book or chat channel without a Team.
     */
    public function assertMayCreatePersonal(string $username, ?string $groupSlug): void
    {
        if ($groupSlug === null || $groupSlug === '') {
            $this->assertNotExternal($username, 'personal collections');
        }
    }

    /**
     * Capabilities this user's Session leaves out: the external set above, and the admin
     * capability for anyone who is not an admin.
     *
     * @return list<string>
     */
    public function excludedJmapCapabilities(string $username): array
    {
        $excluded = $this->isExternal($username) ? self::EXCLUDED_JMAP_CAPABILITIES : [];
        if (! $this->admins->isAdmin($username)) {
            $excluded[] = JmapCapabilities::ADMIN;
        }

        return $excluded;
    }
}
