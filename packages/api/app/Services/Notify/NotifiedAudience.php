<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\ProjectCollaborator;
use App\Models\User;
use App\Services\Federation\Host\FederatedUsername;
use App\Services\Guest\GuestUsername;
use App\Services\Teams\TeamColleagues;

/**
 * Which of the names a write notified its writer may be told about in `X-Wgw-Notified` (#1662).
 *
 * The header exists so the writer's tab can wake those people over a presence room. It must
 * not tell the writer anything the writer could not see already:
 *
 * - A writer who is not a local user (an invited guest, a federated user) gets no names at all.
 *   They are in no Team room, so the names would be of no use, and guests have no directory.
 * - A local writer gets only people who share a Team with them, and the collaborators of a
 *   live Project whose audience includes the writer. Never anyone else, so never the `gst-`
 *   name of a guest on a file share.
 *
 * Real Team membership counts, as for presence rooms: the admin role widens nothing here.
 * Cost: one origin lookup, one Team-mates query and, only for names that are no Team mate,
 * one collaborator query plus one cached audience per Project.
 */
final class NotifiedAudience
{
    public function __construct(private TeamColleagues $teams) {}

    /**
     * @param  list<string>  $names  normalised usernames the writer's request notified
     * @return list<string> the subset the writer may be told about, order kept
     */
    public function visibleTo(string $writer, array $names): array
    {
        if ($names === [] || $this->isExternal($writer)) {
            return [];
        }

        $visible = [];
        $others = [];
        foreach ($names as $name) {
            if ($this->teams->sharesTeamIgnoringAdminRole($writer, $name)) {
                $visible[$name] = true;
            } else {
                $others[] = $name;
            }
        }

        if ($others !== []) {
            foreach ($this->sharedProjectCollaborators($writer, $others) as $name) {
                $visible[$name] = true;
            }
        }

        return array_values(array_filter($names, static fn (string $name): bool => isset($visible[$name])));
    }

    /** A guest or federated user, by reserved name or by origin. A user without a row is local, as in {@see User::isLocal()}. */
    private function isExternal(string $username): bool
    {
        $username = strtolower(trim($username));
        if (GuestUsername::isGuest($username) || str_starts_with($username, FederatedUsername::PREFIX)) {
            return true;
        }
        $origin = User::query()->where('username', $username)->value('origin');

        return $origin !== null && (string) $origin !== User::ORIGIN_LOCAL;
    }

    /**
     * @param  list<string>  $names
     * @return list<string> those of `$names` that collaborate on a live Project whose audience includes `$writer`
     */
    private function sharedProjectCollaborators(string $writer, array $names): array
    {
        $rows = ProjectCollaborator::query()
            ->whereIn('username', $names)
            ->get(['project_id', 'username']);

        $out = [];
        foreach ($rows as $row) {
            $name = strtolower((string) $row->username);
            if (isset($out[$name])) {
                continue;
            }
            if ($this->teams->projectAudience((string) $row->project_id)->contains($writer)) {
                $out[$name] = $name;
            }
        }

        return array_values($out);
    }
}
