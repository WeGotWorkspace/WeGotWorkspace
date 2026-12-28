<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailAccount;
use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Mail\MailAccountAccess;

/**
 * The mail accounts of a JMAP Session (#401): the user's personal mailbox and
 * the mailbox of each Team they belong to, each its own account with only the
 * mail capabilities. `primaryAccounts` for mail point at the personal one.
 */
class MailSessionAccounts
{
    public function __construct(private readonly MailAccountAccess $access) {}

    /**
     * @param  array<string, mixed>  $enabledAccountCapabilities  the set's account capabilities (to see which mail URNs are on)
     * @return array{accounts: array<string, array<string, mixed>>, primary: ?string}
     */
    public function forUser(string $username, array $enabledAccountCapabilities): array
    {
        if (! array_key_exists(JmapCapabilities::MAIL_IETF, $enabledAccountCapabilities)) {
            return ['accounts' => [], 'primary' => null];
        }
        $accounts = [];
        $primary = null;
        foreach ($this->access->usableAccounts($username) as ['account' => $account, 'teamName' => $teamName]) {
            $capabilities = [
                JmapCapabilities::MAIL_IETF => JmapCapabilities::mailIetfAccountCapability(),
                JmapCapabilities::MAIL_ACCOUNT => [
                    'kind' => $account->isTeam() ? 'team' : 'personal',
                    'teamSlug' => $account->isTeam() ? $account->owner_id : null,
                    'teamName' => $teamName,
                    'email' => $account->email,
                    'displayName' => $account->display_name,
                    'status' => $account->status === MailAccount::STATUS_OK ? 'ok' : 'needs_attention',
                ],
            ];
            if (array_key_exists(JmapCapabilities::SUBMISSION, $enabledAccountCapabilities)) {
                $capabilities[JmapCapabilities::SUBMISSION] = ['maxDelayedSend' => 0, 'submissionExtensions' => new \stdClass];
            }
            $accounts[$account->jmap_id] = [
                'name' => $account->isTeam() ? (string) $teamName : $account->email,
                'isPersonal' => ! $account->isTeam(),
                'isReadOnly' => false,
                'accountCapabilities' => $capabilities,
            ];
            if (! $account->isTeam()) {
                $primary = $account->jmap_id;
            }
        }

        return ['accounts' => $accounts, 'primary' => $primary];
    }

    /**
     * The Session state: the capability set's state, plus a suffix while the
     * user has mail accounts, so adding or removing one is a Session change.
     * The Session and every `/jmap` response use this one value (RFC 8620 §3.4).
     *
     */
    public function sessionState(JmapCapabilitySet $capabilities, string $username): string
    {
        $accounts = $this->forUser($username, $capabilities->accountCapabilities())['accounts'];

        return $capabilities->sessionState().($accounts !== [] ? ';m'.substr(sha1(implode(',', array_keys($accounts))), 0, 8) : '');
    }
}
