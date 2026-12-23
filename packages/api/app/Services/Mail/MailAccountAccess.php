<?php

declare(strict_types=1);

namespace App\Services\Mail;

use App\Models\MailAccount;
use App\Services\Teams\TeamMembershipReader;
use App\Services\Teams\TeamRoles;

/**
 * Who may use which mail account (#401): a user uses their personal account
 * and the account of every Team they belong to; leaving a Team removes it at
 * once. Only a Team admin writes the Team account.
 */
class MailAccountAccess
{
    public function __construct(
        private readonly TeamMembershipReader $memberships,
        private readonly TeamRoles $roles,
    ) {}

    /**
     * The personal account first, then the Team accounts by Team slug.
     *
     * @return list<array{account: MailAccount, teamName: ?string}>
     */
    public function usableAccounts(string $username): array
    {
        $teams = [];
        foreach ($this->memberships->teamsOf($username) as $team) {
            $teams[$team['slug']] = $team['displayName'];
        }
        $rows = MailAccount::query()
            ->where(function ($query) use ($username, $teams): void {
                $query->where(fn ($q) => $q->where('owner_type', MailAccount::OWNER_USER)->where('owner_id', $username));
                if ($teams !== []) {
                    $query->orWhere(fn ($q) => $q->where('owner_type', MailAccount::OWNER_TEAM)->whereIn('owner_id', array_keys($teams)));
                }
            })
            ->get();
        $accounts = [];
        foreach ($rows as $account) {
            $accounts[] = [
                'account' => $account,
                'teamName' => $account->isTeam() ? ($teams[$account->owner_id] ?? $account->owner_id) : null,
            ];
        }
        usort($accounts, static fn (array $a, array $b): int => [$a['account']->isTeam(), $a['account']->owner_id] <=> [$b['account']->isTeam(), $b['account']->owner_id]);

        return $accounts;
    }

    /** The account behind a JMAP account id when the user may use it, else null. */
    public function usable(string $username, string $jmapId): ?MailAccount
    {
        foreach ($this->usableAccounts($username) as $entry) {
            if ($entry['account']->jmap_id === $jmapId) {
                return $entry['account'];
            }
        }

        return null;
    }

    public function isTeamMember(string $username, string $teamSlug): bool
    {
        foreach ($this->memberships->teamsOf($username) as $team) {
            if ($team['slug'] === $teamSlug) {
                return true;
            }
        }

        return false;
    }

    public function mayManageTeamAccount(string $username, string $teamSlug): bool
    {
        return $this->isTeamMember($username, $teamSlug) && $this->roles->isTeamAdmin($username, $teamSlug);
    }
}
