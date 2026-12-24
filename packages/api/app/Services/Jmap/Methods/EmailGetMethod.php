<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\MailAccount;
use App\Models\MailMessage;
use App\Services\Imap\ImapException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Images\MailImageSigner;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Jmap\MailEmailView;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Jmap\MailMessageSource;
use App\Services\Mail\Later\MailScheduledSends;
use App\Services\Mail\Later\MailSnoozes;

/**
 * Email/get (RFC 8621 §4.2) on a mail account (#401). Metadata comes from
 * the index; body properties fetch the message from IMAP (one fetch per
 * Email) and are never stored. A message too large to read in one fetch
 * gets empty body lists; its parts still download one by one.
 */
final class EmailGetMethod implements JmapForeignAccountMethodInterface, JmapMethodInterface
{
    use HandlesGetArguments;
    use ServesMailAccounts;

    /** Emails whose bodies one call reads at most. */
    private const MAX_BODIES = 50;

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailMessageSource $source,
        private readonly MailImageSigner $signer,
    ) {}

    public static function name(): string
    {
        return 'Email/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::MAIL_IETF;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $account = $this->mailAccounts->account($username, $args);
        $ids = $this->requestedIds($args);
        if ($ids === null) {
            throw new JmapMethodException('requestTooLarge', 'Email/get needs explicit ids.');
        }
        $properties = $args['properties'] ?? MailEmailView::DEFAULT_PROPERTIES;
        if (! is_array($properties) || ! array_is_list($properties)) {
            throw new JmapMethodException('invalidArguments', 'properties must be null or a list.');
        }
        $wanted = array_fill_keys(array_filter($properties, 'is_string'), true);
        $wantsBody = array_intersect_key($wanted, array_flip(MailEmailView::BODY_PROPERTIES)) !== [];
        $rowIds = [];
        foreach ($ids as $id) {
            $row = MailJmapIds::row(MailJmapIds::EMAIL, $id);
            if ($row !== null) {
                $rowIds[$row] = $id;
            }
        }
        $rows = MailMessage::query()->where('account_id', $account->id)->whereIn('id', array_keys($rowIds))->get()->keyBy('id');
        if ($wantsBody && $rows->count() > self::MAX_BODIES) {
            throw new JmapMethodException('requestTooLarge', 'At most '.self::MAX_BODIES.' Emails with body properties per call.');
        }
        $snoozed = MailSnoozes::forThreads($account->id, array_values(array_unique(array_map('intval', $rows->pluck('thread_id')->all()))));
        $sendAt = MailScheduledSends::forMessageIds($account->id, array_values(array_unique(array_map('strval', $rows->pluck('message_id')->filter()->all()))));
        $list = [];
        $notFound = [];
        foreach ($ids as $id) {
            $row = $rows[MailJmapIds::row(MailJmapIds::EMAIL, $id) ?? 0] ?? null;
            if ($row === null) {
                $notFound[] = $id;

                continue;
            }
            $email = MailEmailView::meta($row);
            if (isset($snoozed[$row->thread_id])) {
                $email['snoozedUntil'] = gmdate('Y-m-d\TH:i:s\Z', $snoozed[$row->thread_id]);
            }
            if ($row->message_id !== null && isset($sendAt[$row->message_id])) {
                $email['sendAt'] = gmdate('Y-m-d\TH:i:s\Z', $sendAt[$row->message_id]);
            }
            if ($wantsBody) {
                $email += $this->body($account, $row, $id, $args, $wanted);
                if (isset($email['remoteImages'])) {
                    // Signed for the caller: the proxy fetches only these ({@see MailImageController}).
                    $email['remoteImages'] = array_map(
                        fn (string $url): array => ['url' => $url, 'sig' => $this->signer->sign($username, $url)],
                        $email['remoteImages'],
                    );
                }
            }
            $list[] = array_intersect_key($email, $wanted + ['id' => true]);
        }

        return [
            'accountId' => $account->jmap_id,
            'state' => MailChangeLog::state($account),
            'list' => $list,
            'notFound' => $notFound,
        ];
    }

    /**
     * @param  array<string, mixed>  $args
     * @param  array<string, true>  $wanted
     * @return array<string, mixed>
     */
    private function body(MailAccount $account, MailMessage $row, string $id, array $args, array $wanted): array
    {
        try {
            $raw = $this->source->raw($account, $row);
        } catch (ImapException) {
            $raw = null;
        }
        if ($raw === null) {
            return ['bodyStructure' => null, 'textBody' => [], 'htmlBody' => [], 'attachments' => [], 'bodyValues' => (object) [], 'remoteImages' => []];
        }

        return MailEmailView::body($id, $raw, $args, $wanted);
    }
}
