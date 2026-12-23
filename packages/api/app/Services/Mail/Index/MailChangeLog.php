<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

use App\Models\MailAccount;
use App\Models\MailChange;
use App\Services\Mail\Sync\MailFreshness;

/**
 * The change log of one mail account: one sequence for Mailbox, Email and
 * Thread changes, so a JMAP state is `s<seq>` for every type. Writers hold
 * the account's sync lock ({@see MailFreshness}).
 */
class MailChangeLog
{
    public const MAILBOX = 'Mailbox';

    public const EMAIL = 'Email';

    public const THREAD = 'Thread';

    public const CREATED = 'c';

    public const UPDATED = 'u';

    public const DESTROYED = 'd';

    public function record(MailAccount $account, string $type, int $objectId, string $kind): void
    {
        $account->state_seq = $account->state_seq + 1;
        MailChange::query()->create([
            'account_id' => $account->id,
            'seq' => $account->state_seq,
            'type' => $type,
            'object_id' => $objectId,
            'kind' => $kind,
        ]);
        $account->save();
    }

    public static function state(MailAccount $account): string
    {
        return 's'.$account->state_seq;
    }

    /**
     * Created, updated and destroyed ids of $type since $sinceState, or null
     * when that state is unknown or older than the log (cannotCalculateChanges).
     * Something created and destroyed in the window is left out; something
     * created and then updated counts as created.
     *
     * @return array{created: list<int>, updated: list<int>, destroyed: list<int>, newState: string, hasMoreChanges: bool}|null
     */
    public function since(MailAccount $account, string $type, string $sinceState, ?int $maxChanges): ?array
    {
        if (preg_match('/^s(\d{1,18})$/', $sinceState, $m) !== 1) {
            return null;
        }
        $since = (int) $m[1];
        if ($since > $account->state_seq) {
            return null;
        }
        $floor = MailChange::query()->where('account_id', $account->id)->min('seq');
        $floor = $floor !== null ? ((int) $floor) - 1 : $account->state_seq;
        if ($since < $floor) {
            return null;
        }
        $rows = MailChange::query()
            ->where('account_id', $account->id)->where('seq', '>', $since)->where('type', $type)
            ->orderBy('seq')
            ->get(['seq', 'object_id', 'kind']);
        $limit = $maxChanges ?? PHP_INT_MAX;
        $states = [];
        $lastSeq = $account->state_seq;
        $hasMore = false;
        foreach ($rows as $row) {
            if (! isset($states[$row->object_id]) && count($states) >= $limit) {
                $hasMore = true;
                break;
            }
            $lastSeq = $row->seq;
            $before = $states[$row->object_id] ?? null;
            $states[$row->object_id] = match (true) {
                $before === self::CREATED && $row->kind === self::DESTROYED => 'gone',
                $before === self::CREATED || $before === 'gone' && $row->kind !== self::DESTROYED => self::CREATED,
                default => $row->kind,
            };
        }
        $out = ['created' => [], 'updated' => [], 'destroyed' => []];
        foreach ($states as $id => $kind) {
            match ($kind) {
                self::CREATED => $out['created'][] = $id,
                self::UPDATED => $out['updated'][] = $id,
                self::DESTROYED => $out['destroyed'][] = $id,
                default => null,
            };
        }

        return $out + ['newState' => 's'.($hasMore ? $lastSeq : $account->state_seq), 'hasMoreChanges' => $hasMore];
    }
}
