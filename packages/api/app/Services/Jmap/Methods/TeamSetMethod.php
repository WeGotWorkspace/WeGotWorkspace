<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapSetErrors;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Teams\TeamMemberDirectory;
use App\Services\Teams\TeamMembershipReader;
use App\Services\Teams\TeamObjects;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Facades\DB;

/**
 * Team/set (#3227): member writes by a team admin of the Team or an organization admin, as a
 * patch on `members`:
 *
 *   "members/erin": {}                      add erin
 *   "members/erin": {"isTeamAdmin": true}   add erin as team admin
 *   "members/erin": null                    remove erin
 *   "members/dave/isTeamAdmin": true|false  appoint or dismiss dave
 *
 * One update is checked whole before anything is written: a Team the caller may not manage is
 * `notFound` (like an unknown Team), an unknown user or a team admin who is not a member is
 * `invalidProperties`, and leaving a Team without its last team admin is `forbidden`. Then it is
 * applied in one transaction, so a refusal while writing leaves the Team as it was, in a fixed
 * order (adds, appointments, dismissals, removals) through {@see TeamMemberDirectory}, which
 * checks the same rules again under its own locks. Each write checks again that the caller may
 * manage the Team, so the caller's own dismissal or removal comes last: written earlier, it would
 * take away the right the next write needs. Removing the caller also ends their team-admin role,
 * so a patch that does both only removes.
 *
 * Creating, renaming and deleting Teams is the organization admin's (#3230): create and destroy
 * are `forbidden` here, and every other property is read-only.
 */
final class TeamSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly TeamObjects $teams,
        private readonly TeamMemberDirectory $directory,
        private readonly TeamRoles $roles,
        private readonly TeamMembershipReader $membership,
    ) {}

    public static function name(): string
    {
        return 'Team/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TEAMS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $oldState = $this->teams->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = ['type' => 'forbidden', 'description' => 'Teams are created by an organization admin.'];
        }
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if (is_string($id) && $id !== '') {
                $notDestroyed[$id] = ['type' => 'forbidden', 'description' => 'Teams are deleted by an organization admin.'];
            }
        }

        $updated = [];
        $notUpdated = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            try {
                $this->update($username, $id, $patch);
                $updated[$id] = null;
            } catch (TeamSetRefusal $e) {
                $notUpdated[$id] = $e->setError;
            } catch (ApiHttpException $e) {
                $notUpdated[$id] = self::fromDirectory($e, []);
            } catch (\Throwable $e) {
                $notUpdated[$id] = JmapSetErrors::serverFail($e);
            }
            $this->teams->forget();
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $this->teams->state($username),
            'created' => [],
            'updated' => $updated,
            'destroyed' => [],
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    private function update(string $viewer, string $slug, mixed $patch): void
    {
        if (! is_array($patch) || ($patch !== [] && array_is_list($patch))) {
            throw new TeamSetRefusal(['type' => 'invalidPatch', 'description' => 'The update must be a PatchObject.']);
        }
        if (preg_match('/^[a-z0-9_-]+$/', $slug) !== 1 || ! $this->directory->mayManage($viewer, $slug)) {
            throw new TeamSetRefusal(['type' => 'notFound', 'description' => 'Team not found.']);
        }

        $ops = $this->parse($patch);
        $this->check($slug, $ops);

        $self = TeamMembershipReader::normalise($viewer);
        $selfRemoval = $ops['remove'][$self] ?? null;
        $selfDismissal = $selfRemoval === null ? ($ops['dismiss'][$self] ?? null) : null;
        unset($ops['remove'][$self], $ops['dismiss'][$self]);

        DB::connection('wgw')->transaction(function () use ($viewer, $slug, $ops, $self, $selfRemoval, $selfDismissal): void {
            foreach ($ops['add'] as $username => $path) {
                $username = (string) $username;
                $this->apply($path, fn () => $this->directory->setMembership($viewer, $slug, $username, true));
            }
            foreach ($ops['appoint'] as $username => $path) {
                $username = (string) $username;
                $this->apply($path, fn () => $this->directory->setTeamAdmin($viewer, $slug, $username, true));
            }
            foreach ($ops['dismiss'] as $username => $path) {
                $username = (string) $username;
                $this->apply($path, fn () => $this->directory->setTeamAdmin($viewer, $slug, $username, false));
            }
            foreach ($ops['remove'] as $username => $path) {
                $username = (string) $username;
                $this->apply($path, fn () => $this->directory->setMembership($viewer, $slug, $username, false));
            }
            if ($selfDismissal !== null) {
                $this->apply($selfDismissal, fn () => $this->directory->setTeamAdmin($viewer, $slug, $self, false));
            }
            if ($selfRemoval !== null) {
                $this->apply($selfRemoval, fn () => $this->directory->setMembership($viewer, $slug, $self, false));
            }
        });
    }

    /**
     * @param  array<string, mixed>  $patch
     * @return array{add: array<string, string>, remove: array<string, string>, appoint: array<string, string>, dismiss: array<string, string>} username => patch path
     */
    private function parse(array $patch): array
    {
        $ops = ['add' => [], 'remove' => [], 'appoint' => [], 'dismiss' => []];
        foreach ($patch as $path => $value) {
            $path = (string) $path;
            if (preg_match('#^members/([^/]+)$#', $path, $m) === 1) {
                $username = $this->username($m[1], $path);
                if ($value === null) {
                    $ops['remove'][$username] = $path;
                } elseif (is_array($value) && ($value === [] || ! array_is_list($value))
                    && array_diff(array_keys($value), ['isTeamAdmin']) === []
                    && is_bool($value['isTeamAdmin'] ?? false)) {
                    $ops['add'][$username] = $path;
                    if (($value['isTeamAdmin'] ?? false) === true) {
                        $ops['appoint'][$username] = $path;
                    }
                } else {
                    throw self::invalid($path, 'A member is added with {} or {"isTeamAdmin": true}, and removed with null.');
                }
            } elseif (preg_match('#^members/([^/]+)/isTeamAdmin$#', $path, $m) === 1 && is_bool($value)) {
                $ops[$value ? 'appoint' : 'dismiss'][$this->username($m[1], $path)] = $path;
            } else {
                throw self::invalid($path, 'Only members/{username} and members/{username}/isTeamAdmin can be changed.');
            }
        }
        foreach ([['add', 'remove'], ['appoint', 'dismiss'], ['appoint', 'remove']] as [$a, $b]) {
            $both = array_intersect_key($ops[$a], $ops[$b]);
            if ($both !== []) {
                throw self::invalid((string) reset($both), 'One update cannot both '.$a.' and '.$b.' a member.');
            }
        }

        return $ops;
    }

    /**
     * The rules {@see TeamMemberDirectory} enforces per write, checked for the whole update first
     * so a refused update writes nothing.
     *
     * @param  array{add: array<string, string>, remove: array<string, string>, appoint: array<string, string>, dismiss: array<string, string>}  $ops
     */
    private function check(string $slug, array $ops): void
    {
        $members = array_flip($this->membership->memberUsernamesOf($slug));
        $after = array_diff_key($members + $ops['add'], $ops['remove']);
        foreach ($ops['appoint'] as $username => $path) {
            if (! isset($after[$username])) {
                throw self::invalid($path, 'Only a member of the team can be its team admin.');
            }
        }
        $admins = $this->roles->teamAdminsOf($slug);
        $adminsAfter = array_intersect_key(array_diff_key(array_flip($admins) + $ops['appoint'], $ops['dismiss']), $after);
        if ($admins !== [] && $adminsAfter === []) {
            throw new TeamSetRefusal(['type' => 'forbidden', 'description' => 'A Team needs at least one team admin. Appoint another first.']);
        }
    }

    private function username(string $segment, string $path): string
    {
        // RFC 6901 escapes; usernames never hold them, but a pointer may.
        $segment = str_replace(['~1', '~0'], ['/', '~'], $segment);
        try {
            return $this->directory->existingUsername($segment);
        } catch (ApiHttpException) {
            throw self::invalid($path, 'User not found.');
        }
    }

    private function apply(string $path, \Closure $write): void
    {
        try {
            $write();
        } catch (ApiHttpException $e) {
            throw new TeamSetRefusal(self::fromDirectory($e, [$path]));
        }
    }

    /**
     * @param  list<string>  $properties
     * @return array<string, mixed>
     */
    private static function fromDirectory(ApiHttpException $e, array $properties): array
    {
        return match ($e->errorCode()) {
            'last_team_admin' => ['type' => 'forbidden', 'description' => $e->getMessage()],
            'not_a_member' => ['type' => 'invalidProperties', 'description' => $e->getMessage(), 'properties' => $properties],
            default => JmapSetErrors::fromApiException($e),
        };
    }

    private static function invalid(string $path, string $description): TeamSetRefusal
    {
        return new TeamSetRefusal(['type' => 'invalidProperties', 'description' => $description, 'properties' => [$path]]);
    }
}
