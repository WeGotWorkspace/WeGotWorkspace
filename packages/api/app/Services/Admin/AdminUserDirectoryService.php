<?php

declare(strict_types=1);

namespace App\Services\Admin;

use App\Models\Principal;
use App\Models\User;
use App\Models\UserMfa;
use App\Services\Settings\GroupDirectoryService;
use Illuminate\Support\Carbon;

final class AdminUserDirectoryService
{
    public function __construct(private GroupDirectoryService $groups) {}

    /**
     * @return list<array{id: string, username: string, email: string, displayName: string, groups: list<string>, createdAt: ?string, enabled: bool, isAdmin: bool, mfaEnabled: bool}>
     */
    public function listSummaries(): array
    {
        $groupMembers = [];
        foreach ($this->groups->listGroupSummaries() as $group) {
            $groupMembers[(string) $group['id']] = $this->groups->memberPrincipalUris((string) $group['id']);
        }

        $mfaOn = array_fill_keys(
            UserMfa::query()->whereNotNull('enabled_at')->pluck('username')->map(static fn ($u): string => (string) $u)->all(),
            true,
        );

        $users = [];
        foreach (User::query()->orderBy('username')->get() as $user) {
            $username = (string) $user->username;
            $principal = 'principals/'.$username;
            $principalRow = Principal::forUsername($username);
            $memberOf = [];
            foreach ($groupMembers as $groupUri => $members) {
                if (in_array($principal, $members, true)) {
                    $memberOf[] = $groupUri;
                }
            }

            $users[] = [
                'id' => $username,
                'username' => $username,
                'email' => (string) ($principalRow->email ?? ''),
                'displayName' => trim((string) ($principalRow->displayname ?? '')) ?: $username,
                'groups' => $memberOf,
                'createdAt' => self::isoTime($user->getAttribute('created_at')),
                'enabled' => $user->isEnabled(),
                'isAdmin' => $user->is_admin === true,
                'mfaEnabled' => isset($mfaOn[strtolower($username)]),
            ];
        }

        return $users;
    }

    /** The row's creation time as ISO 8601 UTC; null when the row has none. */
    private static function isoTime(mixed $value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }

        return Carbon::parse($value)->utc()->toIso8601ZuluString();
    }
}
