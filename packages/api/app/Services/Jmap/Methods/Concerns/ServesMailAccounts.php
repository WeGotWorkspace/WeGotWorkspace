<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Services\Jmap\JmapMethodException;
use App\Services\Mail\Index\MailChangeLog;

/**
 * For RFC 8621 methods on mail accounts (#401): the dispatcher accepts a
 * `mail-…` accountId the caller may use. Expects `$this->mailAccounts`.
 */
trait ServesMailAccounts
{
    public function acceptsAccount(string $username, string $accountId): bool
    {
        return $this->mailAccounts->accepts($username, $accountId);
    }

    /**
     * Standard /changes response for one type, or cannotCalculateChanges.
     *
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function mailChanges(string $username, array $args, string $type, string $prefix, MailChangeLog $log): array
    {
        $account = $this->mailAccounts->account($username, $args);
        $since = $args['sinceState'] ?? null;
        if (! is_string($since)) {
            throw new JmapMethodException('invalidArguments', 'sinceState is required.');
        }
        $max = $args['maxChanges'] ?? null;
        if ($max !== null && (! is_int($max) || $max < 1)) {
            throw new JmapMethodException('invalidArguments', 'maxChanges must be null or a positive integer.');
        }
        $changes = $log->since($account, $type, $since, $max);
        if ($changes === null) {
            throw new JmapMethodException('cannotCalculateChanges');
        }
        $ids = static fn (array $rows): array => array_map(static fn (int $id): string => $prefix.$id, $rows);

        return [
            'accountId' => $account->jmap_id,
            'oldState' => $since,
            'newState' => $changes['newState'],
            'hasMoreChanges' => $changes['hasMoreChanges'],
            'created' => $ids($changes['created']),
            'updated' => $ids($changes['updated']),
            'destroyed' => $ids($changes['destroyed']),
        ];
    }
}
