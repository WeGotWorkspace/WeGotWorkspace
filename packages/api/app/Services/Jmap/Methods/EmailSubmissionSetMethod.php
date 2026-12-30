<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapException;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ServesMailAccounts;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Jmap\MailMessageSource;
use App\Services\Mail\Later\MailDueWork;
use App\Services\Mail\Later\MailScheduledSends;
use App\Services\Mail\MailAccountStore;
use App\Services\Mail\MailSmtpException;
use App\Services\Mail\MailSmtpGateway;
use App\Services\Mail\Write\MailCreationIds;
use App\Services\Mail\Write\MailEmailSet;
use App\Services\Mail\Write\MailSentCopy;
use App\Services\Mail\Write\MailSetException;
use App\Services\Mail\Write\MailWriter;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\RateLimiter;

/**
 * EmailSubmission/set (RFC 8621 §7.5) on a mail account (#401): create only.
 * Sends the stored Email (usually a draft the app just created) by SMTP, with
 * the Bcc header removed, then runs `onSuccessUpdateEmail` /
 * `onSuccessDestroyEmail` as an implicit Email/set — that is how the app
 * files the message in Sent. Nothing is queued: a submission is final when
 * the SMTP server accepted it.
 */
final class EmailSubmissionSetMethod implements JmapForeignAccountMethodInterface, JmapImplicitResponsesInterface, JmapMethodInterface
{
    use ServesMailAccounts;

    /** Sends per account per hour. */
    public const SENDS_PER_HOUR = 200;

    private const MAX_RECIPIENTS = 100;

    /** @var list<array{0: string, 1: array<string, mixed>}> */
    private array $implicit = [];

    public function __construct(
        private readonly MailJmapAccounts $mailAccounts,
        private readonly MailMessageSource $source,
        private readonly MailAccountStore $store,
        private readonly MailSmtpGateway $smtp,
        private readonly MailCreationIds $creationIds,
        private readonly MailEmailSet $emailSet,
        private readonly MailSentCopy $sentCopy,
        private readonly MailWriter $writer,
        private readonly MailScheduledSends $later,
    ) {}

    public static function name(): string
    {
        return 'EmailSubmission/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::SUBMISSION;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function takeImplicitResponses(): array
    {
        $out = $this->implicit;
        $this->implicit = [];

        return $out;
    }

    public function handle(string $username, array $args): array
    {
        $this->implicit = [];
        $account = $this->mailAccounts->account($username, $args);
        if (($args['update'] ?? null) !== null || ($args['destroy'] ?? null) !== null) {
            throw new JmapMethodException('invalidArguments', 'Submissions are final: only create is supported.');
        }
        $create = $args['create'] ?? [];
        if (! is_array($create) || (array_is_list($create) && $create !== [])) {
            throw new JmapMethodException('invalidArguments', 'create must be an object.');
        }
        $created = $notCreated = [];
        /** @var array<string, string> $emailIdOf submission id or #creationId => Email id */
        $emailIdOf = [];
        $rawOf = [];
        foreach ($create as $creationId => $submission) {
            $creationId = (string) $creationId;
            try {
                [$id, $emailId, $raw] = $this->submit($account, is_array($submission) ? $submission : []);
                $rawOf[$emailId] = $raw;
                $created[$creationId] = ['id' => $id, 'undoStatus' => 'final', 'sendAt' => gmdate('Y-m-d\TH:i:s\Z')];
                $emailIdOf['#'.$creationId] = $emailId;
                $emailIdOf[$id] = $emailId;
            } catch (MailSetException $e) {
                $notCreated[$creationId] = $e->toSetError();
            }
        }
        $state = 'u'.$account->state_seq;
        // Before runOnSuccess: an onSuccessDestroyEmail draft row must still exist to be filed.
        $unfiled = $this->fileSentCopies($account, $username, $args, $emailIdOf, $rawOf);
        $this->runOnSuccess($username, $account, $args, $emailIdOf, $unfiled);

        return [
            'accountId' => $account->jmap_id,
            'oldState' => $state,
            'newState' => $state,
            'created' => $created === [] ? null : $created,
            'notCreated' => $notCreated === [] ? null : $notCreated,
            'updated' => null,
            'destroyed' => null,
            'notUpdated' => null,
            'notDestroyed' => null,
        ];
    }

    /**
     * @param  array<string, mixed>  $submission
     * @return array{string, string, string} submission id, Email id, the raw message as sent (Bcc kept)
     */
    private function submit(MailAccount $account, array $submission): array
    {
        $identityId = $submission['identityId'] ?? null;
        if ($identityId !== IdentityGetMethod::ID) {
            throw new MailSetException('invalidProperties', 'identityId must name the account\'s identity.');
        }
        $emailId = $this->creationIds->resolve($submission['emailId'] ?? null);
        $rowId = MailJmapIds::row(MailJmapIds::EMAIL, $emailId);
        $row = $rowId === null ? null : MailMessage::query()->where('account_id', $account->id)->find($rowId);
        if ($row === null || $emailId === null) {
            throw new MailSetException('invalidProperties', 'emailId must name an Email of this account.');
        }

        return ['sub-'.bin2hex(random_bytes(8)), $emailId, $this->deliver($account, $row, $submission['envelope'] ?? null)];
    }

    /**
     * Send the stored message $row by SMTP, without its Bcc header. Also the scheduled send of
     * a draft ({@see MailDueWork}), which gives it the time of
     * sending as its Date ($restamp). Answers the raw message as stored (Bcc kept).
     */
    public function deliver(MailAccount $account, MailMessage $row, mixed $envelope = null, bool $restamp = false): string
    {
        if (! self::isFromAccount($row, $account)) {
            // Only what this mailbox wrote goes out: a received message keeps its sender's From,
            // and sending it on would look like mail from that person (RFC 8621 forbiddenFrom).
            throw new MailSetException('forbiddenFrom', 'Only a message from this mailbox\'s own address can be sent.');
        }
        $recipients = $this->recipients($row, $envelope);
        if ($recipients === []) {
            throw new MailSetException('noRecipients', 'The message has no recipients.');
        }
        if (count($recipients) > self::MAX_RECIPIENTS) {
            throw new MailSetException('tooManyRecipients', 'At most '.self::MAX_RECIPIENTS.' recipients.');
        }
        $key = 'mail-send:'.$account->id;
        if (RateLimiter::tooManyAttempts($key, self::SENDS_PER_HOUR)) {
            throw new MailSetException('forbiddenToSend', 'Too many messages sent from this mailbox in the last hour.');
        }
        try {
            $raw = $this->source->raw($account, $row);
        } catch (ImapException $e) {
            throw new MailSetException('serverFail', 'The message could not be read from the mail server ('.$e->errorCode.').');
        }
        if ($raw === null) {
            throw new MailSetException('invalidEmail', 'The message could not be read from the mail server.');
        }
        RateLimiter::hit($key, 3600);
        $out = self::withoutBcc($raw);
        try {
            $this->smtp->send($this->store->smtp($account), $restamp ? self::dated($out, time()) : $out, $account->email, $recipients);
        } catch (MailSmtpException $e) {
            throw new MailSetException(
                $e->errorCode === MailSmtpException::AUTH_FAILED ? 'forbiddenToSend' : 'serverFail',
                'Sending failed ('.$e->errorCode.').',
            );
        }

        return $raw;
    }

    /** The stored message names exactly one sender, and it is the mailbox's own address. */
    private static function isFromAccount(MailMessage $row, MailAccount $account): bool
    {
        $from = $row->from_json !== null ? json_decode($row->from_json, true) : null;
        if (! is_array($from) || count($from) !== 1) {
            return false;
        }
        $email = is_array($from[0] ?? null) ? ($from[0]['email'] ?? null) : null;

        return is_string($email) && strcasecmp($email, $account->email) === 0;
    }

    /** @return list<string> */
    private function recipients(MailMessage $row, mixed $envelope): array
    {
        if (is_array($envelope) && is_array($envelope['rcptTo'] ?? null)) {
            $list = array_map(static fn (mixed $r): mixed => is_array($r) ? ($r['email'] ?? null) : null, $envelope['rcptTo']);
        } else {
            $list = [];
            foreach ([$row->to_json, $row->cc_json, $row->bcc_json] as $json) {
                $decoded = $json !== null ? json_decode($json, true) : [];
                foreach (is_array($decoded) ? $decoded : [] as $address) {
                    $list[] = is_array($address) ? ($address['email'] ?? null) : null;
                }
            }
        }
        $out = [];
        foreach ($list as $address) {
            if (! is_string($address) || filter_var($address, FILTER_VALIDATE_EMAIL) === false) {
                throw new MailSetException('invalidRecipients', 'Not a valid recipient address.');
            }
            $out[strtolower($address)] = $address;
        }

        return array_values($out);
    }

    /**
     * @param  array<string, mixed>  $args
     * @param  array<string, string>  $emailIdOf
     * @param  list<string>  $unfiled  Email ids whose copy never reached Sent: never destroyed
     */
    private function runOnSuccess(string $username, MailAccount $account, array $args, array $emailIdOf, array $unfiled = []): void
    {
        $update = [];
        foreach (is_array($args['onSuccessUpdateEmail'] ?? null) ? $args['onSuccessUpdateEmail'] : [] as $ref => $patch) {
            if (isset($emailIdOf[(string) $ref]) && is_array($patch)) {
                $update[$emailIdOf[(string) $ref]] = $patch;
            }
        }
        $destroy = [];
        foreach (is_array($args['onSuccessDestroyEmail'] ?? null) ? $args['onSuccessDestroyEmail'] : [] as $ref) {
            if (is_string($ref) && isset($emailIdOf[$ref]) && ! in_array($emailIdOf[$ref], $unfiled, true)) {
                $destroy[] = $emailIdOf[$ref];
            }
        }
        // A provider that filed its own copy of this message in Sent gets no second one: the move
        // becomes a destroy. Only when that copy is there; otherwise ours is moved.
        $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->first();
        $sentId = $sent === null ? null : MailJmapIds::id(MailJmapIds::MAILBOX, (int) $sent->id);
        $moves = [];
        if ($sentId !== null) {
            foreach ($update as $emailId => $patch) {
                if (! self::movesInto($patch, $sentId)) {
                    continue;
                }
                $rowId = MailJmapIds::row(MailJmapIds::EMAIL, $emailId);
                $row = $rowId === null ? null : MailMessage::query()->where('account_id', $account->id)->find($rowId);
                if ($row !== null && $this->sentCopy->providerFiled($account, $row)) {
                    unset($update[$emailId]);
                    $destroy[] = $emailId;
                } elseif ($row !== null) {
                    $moves[$emailId] = $row;
                }
            }
        }
        // A kept original reads as sent (no `$draft`): a replay or Send later does not send it again.
        foreach ($unfiled as $emailId) {
            $update[$emailId] = [...($update[$emailId] ?? []), 'keywords/$draft' => null];
        }
        if ($update === [] && $destroy === []) {
            return;
        }
        $result = $this->emailSet->run($username, $account->refresh(), [
            'update' => $update === [] ? null : $update,
            'destroy' => $destroy === [] ? null : $destroy,
        ]);
        $this->implicit[] = ['Email/set', $this->retryMoves($username, $account, $update, $moves, $result)];
    }

    /**
     * A sent message whose move to Sent failed is tried once more; if that fails too, the
     * per-minute task files it, and the failure stays in the answer so the client can say so.
     *
     * @param  array<string, mixed>  $update
     * @param  array<string, MailMessage>  $moves
     * @param  array<string, mixed>  $result
     * @return array<string, mixed>
     */
    private function retryMoves(string $username, MailAccount $account, array $update, array $moves, array $result): array
    {
        $failed = array_filter(
            array_intersect_key(is_array($result['notUpdated'] ?? null) ? $result['notUpdated'] : [], $moves),
            static fn (mixed $error): bool => (is_array($error) ? ($error['type'] ?? '') : '') !== 'notFound',
        );
        if ($failed === []) {
            return $result;
        }
        $again = $this->emailSet->run($username, $account->refresh(), ['update' => array_intersect_key($update, $failed)]);
        foreach (is_array($again['updated'] ?? null) ? $again['updated'] : [] as $emailId => $value) {
            unset($result['notUpdated'][$emailId]);
            $result['updated'] = [...(is_array($result['updated'] ?? null) ? $result['updated'] : []), $emailId => $value];
        }
        $left = array_keys(is_array($again['notUpdated'] ?? null) ? $again['notUpdated'] : []);
        if ($left !== []) {
            // Waiting for the per-minute task, the copy reads as sent: a replay does not send it again.
            $this->emailSet->run($username, $account->refresh(), [
                'update' => array_fill_keys($left, ['keywords/$draft' => null]),
            ]);
        }
        foreach ($left as $emailId) {
            try {
                $handed = $this->later->fileLater($account, $username, $moves[$emailId]);
            } catch (ImapException) {
                $handed = false;
            }
            Log::error('Sent message not moved to Sent.', ['account' => $account->id, 'retry' => $handed]);
        }
        if (($result['notUpdated'] ?? null) === []) {
            $result['notUpdated'] = null;
        }

        return $result;
    }

    /**
     * Sent holds every sent message once. A message that onSuccessUpdateEmail moves into Sent
     * is that copy (runOnSuccess). Any other is appended to Sent, read, unless the provider
     * files its own copy or the message already sits in Sent.
     *
     * @param  array<string, mixed>  $args
     * @param  array<string, string>  $emailIdOf
     * @param  array<string, string>  $rawOf  Email id => raw message
     * @return list<string> Email ids with no copy in Sent (APPEND failed, or no Sent folder): the original stays and is never destroyed
     */
    private function fileSentCopies(MailAccount $account, string $username, array $args, array $emailIdOf, array $rawOf): array
    {
        $unfiled = [];
        if ($rawOf === []) {
            return $unfiled;
        }
        $sent = MailMailbox::query()->where('account_id', $account->id)->where('role', 'sent')->first();
        if ($sent === null) {
            // No Sent folder: every sent message is its only copy.
            return array_map('strval', array_keys($rawOf));
        }
        $sentId = MailJmapIds::id(MailJmapIds::MAILBOX, (int) $sent->id);
        $moved = [];
        foreach (is_array($args['onSuccessUpdateEmail'] ?? null) ? $args['onSuccessUpdateEmail'] : [] as $ref => $patch) {
            if (isset($emailIdOf[(string) $ref]) && is_array($patch) && self::movesInto($patch, $sentId)) {
                $moved[$emailIdOf[(string) $ref]] = true;
            }
        }
        foreach ($rawOf as $emailId => $raw) {
            if (isset($moved[$emailId])) {
                continue;
            }
            $rowId = MailJmapIds::row(MailJmapIds::EMAIL, $emailId);
            $row = $rowId === null ? null : MailMessage::query()->where('account_id', $account->id)->find($rowId);
            if ($row === null || (int) $row->mailbox_id === (int) $sent->id) {
                continue;
            }
            if ($this->sentCopy->providerFiled($account, $row)) {
                continue;
            }
            if (! $this->appendOnce($account, $sent, $raw, (string) $row->message_id)) {
                $unfiled[] = (string) $emailId;
                try {
                    $this->later->fileLater($account, $username, $row);
                } catch (ImapException) {
                    // Stays in place; nothing is destroyed.
                }
            }
        }

        return $unfiled;
    }

    /**
     * APPEND the sent message to Sent, tried twice. Before the second try Sent is searched for
     * its Message-ID: an APPEND that landed but whose answer was lost is not repeated.
     */
    private function appendOnce(MailAccount $account, MailMailbox $sent, string $raw, string $messageId): bool
    {
        for ($try = 0; $try < 2; $try++) {
            if ($try > 0 && $messageId !== '' && $this->sentCopy->inSent($account, $sent, $messageId)) {
                return true;
            }
            try {
                $this->writer->append($account, $sent, $raw, ['$seen']);

                return true;
            } catch (ImapException|MailSetException) {
                // The message went out; try once more, then say so in the log.
            }
        }
        Log::error('Sent message not appended to Sent; the original stays.', ['account' => $account->id]);

        return false;
    }

    /** @param  array<string, mixed>  $patch */
    private static function movesInto(array $patch, string $mailboxId): bool
    {
        if (($patch['mailboxIds/'.$mailboxId] ?? null) === true) {
            return true;
        }

        return is_array($patch['mailboxIds'] ?? null) && ($patch['mailboxIds'][$mailboxId] ?? null) === true;
    }

    /** The raw message with its Date header set to $time. */
    public static function dated(string $raw, int $time): string
    {
        $split = preg_split('/(\r?\n\r?\n)/', $raw, 2, PREG_SPLIT_DELIM_CAPTURE);
        if ($split === false || count($split) < 3) {
            return $raw;
        }
        [$head, $gap, $body] = $split;
        $date = 'Date: '.gmdate('D, d M Y H:i:s', $time).' +0000';
        $head = preg_replace('/^date:[^\r\n]*(\r?\n[ \t][^\r\n]*)*/im', $date, $head, 1, $count) ?? $head;
        if ($count === 0) {
            $head = $date."\r\n".$head;
        }

        return $head.$gap.$body;
    }

    /** The raw message without its Bcc header (and the header's folded lines). */
    public static function withoutBcc(string $raw): string
    {
        $split = preg_split('/\r?\n\r?\n/', $raw, 2);
        if ($split === false || count($split) < 2) {
            return $raw;
        }
        [$head, $body] = $split;
        $lines = preg_split('/\r?\n/', $head) ?: [];
        $kept = [];
        $skipping = false;
        foreach ($lines as $line) {
            if ($line !== '' && ($line[0] === ' ' || $line[0] === "\t")) {
                if (! $skipping) {
                    $kept[] = $line;
                }

                continue;
            }
            $skipping = preg_match('/^bcc\s*:/i', $line) === 1;
            if (! $skipping) {
                $kept[] = $line;
            }
        }

        return implode("\r\n", $kept)."\r\n\r\n".$body;
    }
}
