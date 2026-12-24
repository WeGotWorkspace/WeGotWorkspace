<?php

declare(strict_types=1);

namespace App\Services\Mail\Write;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapException;
use App\Services\Jmap\JmapMethodException;
use App\Services\Mail\Index\MailChangeLog;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Jmap\MailJmapIds;
use App\Services\Mail\Later\MailScheduledSends;
use App\Services\Mail\Later\MailSnoozes;

/**
 * Email/set (RFC 8621 §4.6) on a mail account (#401 chunk F), also used for
 * the implicit Email/set of EmailSubmission/set.
 *
 * - create: builds the message ({@see MailMessageComposer}) and APPENDs it to
 *   its one mailbox (drafts, or a sent copy). A create that names a `messageId`
 *   this account already holds answers that message instead: the app's outbox
 *   replays a send whose answer it never got, and must not store it twice;
 * - update: `keywords` / `keywords/<k>` and `mailboxIds` / `mailboxIds/<id>`;
 *   an Email is in exactly one mailbox. Two WGW properties live in our own
 *   tables, not at the provider: `snoozedUntil` snoozes the Email's thread
 *   ({@see MailSnoozes}) and `sendAt` sends a draft later
 *   ({@see MailScheduledSends}); a create in Drafts may carry `sendAt` too;
 * - destroy: expunges the message for good. The app moves mail to Trash and
 *   destroys only from there.
 */
final class MailEmailSet
{
    public const MAX_OBJECTS = 500;

    public function __construct(
        private readonly MailWriter $writer,
        private readonly MailMessageComposer $composer,
        private readonly MailCreationIds $creationIds,
        private readonly MailSnoozes $snoozes,
        private readonly MailScheduledSends $scheduled,
    ) {}

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    public function run(string $username, MailAccount $account, array $args): array
    {
        $create = $this->map($args['create'] ?? null, 'create');
        $update = $this->map($args['update'] ?? null, 'update');
        $destroy = $args['destroy'] ?? null;
        if ($destroy !== null && (! is_array($destroy) || ! array_is_list($destroy))) {
            throw new JmapMethodException('invalidArguments', 'destroy must be null or a list of ids.');
        }
        $destroy ??= [];
        if (count($create) + count($update) + count($destroy) > self::MAX_OBJECTS) {
            throw new JmapMethodException('requestTooLarge', 'At most '.self::MAX_OBJECTS.' objects per call.');
        }
        $ifInState = $args['ifInState'] ?? null;
        $oldState = MailChangeLog::state($account);
        if ($ifInState !== null && $ifInState !== $oldState) {
            throw new JmapMethodException('stateMismatch');
        }

        $created = $notCreated = $updated = $notUpdated = $destroyed = $notDestroyed = [];
        foreach ($create as $creationId => $object) {
            try {
                $row = $this->create($username, $account, is_array($object) ? $object : []);
                $id = MailJmapIds::id(MailJmapIds::EMAIL, $row->id);
                $this->creationIds->remember((string) $creationId, $id);
                $created[$creationId] = [
                    'id' => $id,
                    'blobId' => 'mb-'.$id,
                    'threadId' => MailJmapIds::id(MailJmapIds::THREAD, $row->thread_id),
                    'size' => $row->size,
                ];
            } catch (MailSetException $e) {
                $notCreated[$creationId] = $e->toSetError();
            } catch (ImapException $e) {
                $notCreated[$creationId] = self::imapError($e);
            }
        }
        foreach ($update as $id => $patch) {
            $resolved = $this->creationIds->resolve((string) $id);
            try {
                $this->update($username, $account, $this->row($account, $resolved), is_array($patch) ? $patch : []);
                $updated[$id] = null;
            } catch (MailSetException $e) {
                $notUpdated[$id] = $e->toSetError();
            } catch (ImapException $e) {
                $notUpdated[$id] = self::imapError($e);
            }
        }
        foreach ($destroy as $id) {
            $key = is_string($id) ? $id : '';
            try {
                $this->writer->destroy($account, $this->row($account, $this->creationIds->resolve($id)));
                $destroyed[] = $key;
            } catch (MailSetException $e) {
                $notDestroyed[$key] = $e->toSetError();
            } catch (ImapException $e) {
                $notDestroyed[$key] = self::imapError($e);
            }
        }
        $account->refresh();

        return self::response($account, $oldState, compact('created', 'updated', 'destroyed', 'notCreated', 'notUpdated', 'notDestroyed'));
    }

    /**
     * A Foo/set response: empty lists are null, as RFC 8620 §5.3 allows.
     *
     * @param  array<string, array<mixed>>  $results  created, updated, destroyed and their not* counterparts
     * @return array<string, mixed>
     */
    public static function response(MailAccount $account, string $oldState, array $results): array
    {
        $response = ['accountId' => $account->jmap_id, 'oldState' => $oldState, 'newState' => MailChangeLog::state($account)];
        foreach ($results as $key => $list) {
            $response[$key] = $list === [] ? null : $list;
        }

        return $response;
    }

    /** @param  array<string, mixed>  $object */
    private function create(string $username, MailAccount $account, array $object): MailMessage
    {
        $mailboxIds = $object['mailboxIds'] ?? null;
        $ids = is_array($mailboxIds) ? array_keys(array_filter($mailboxIds, static fn (mixed $v): bool => $v === true)) : [];
        if (count($ids) !== 1) {
            throw MailSetException::invalid('An Email is in exactly one mailbox.', ['mailboxIds']);
        }
        $mailbox = $this->mailbox($account, (string) $ids[0]);
        $keywords = $object['keywords'] ?? [];
        if (! is_array($keywords)) {
            throw MailSetException::invalid('keywords must be an object.', ['keywords']);
        }
        $sendAt = array_key_exists('sendAt', $object) ? self::utcDate($object['sendAt'], 'sendAt') : null;
        unset($object['sendAt']);
        // Refused before anything is stored: a send-later message is a draft in Drafts.
        if ($sendAt !== null && ($mailbox->role !== 'drafts' || ($keywords['$draft'] ?? null) !== true)) {
            throw MailSetException::invalid('Only a draft in Drafts can be sent later.', ['sendAt']);
        }
        $row = $this->replayed($account, $object['messageId'] ?? null);
        if ($row === null) {
            $raw = $this->composer->compose($username, $account, $object);
            $row = $this->writer->append($account, $mailbox, $raw, $this->keywordList($keywords));
        }
        if ($sendAt !== null) {
            $this->scheduled->set($account, $username, $row, $sendAt);
        }

        return $row;
    }

    /** The message an earlier create with this one `messageId` made, if the account holds it. */
    private function replayed(MailAccount $account, mixed $messageId): ?MailMessage
    {
        if (! is_array($messageId) || count($messageId) !== 1 || ! is_string($messageId[0] ?? null)) {
            return null;
        }
        $id = trim($messageId[0], '<>');

        return $id === '' ? null : MailMessage::query()->where('account_id', $account->id)
            ->where('message_id', mb_strcut($id, 0, 255))->orderBy('id')->first();
    }

    /** @param  array<string, mixed>  $patch */
    private function update(string $username, MailAccount $account, MailMessage $row, array $patch): void
    {
        $later = [];
        foreach (['snoozedUntil', 'sendAt'] as $property) {
            if (array_key_exists($property, $patch)) {
                $later[$property] = self::utcDate($patch[$property], $property);
                unset($patch[$property]);
            }
        }

        $keywords = array_fill_keys(MailKeywords::decode($row->keywords), true);
        $mailboxes = [MailJmapIds::id(MailJmapIds::MAILBOX, $row->mailbox_id) => true];
        $keywordsChanged = $mailboxChanged = false;
        foreach ($patch as $path => $value) {
            $path = (string) $path;
            if ($path === 'keywords') {
                if (! is_array($value)) {
                    throw MailSetException::invalid('keywords must be an object.', ['keywords']);
                }
                $keywords = array_fill_keys($this->keywordList($value), true);
                $keywordsChanged = true;
            } elseif (str_starts_with($path, 'keywords/')) {
                $keyword = strtolower(substr($path, 9));
                if ($value === true) {
                    $keywords[$keyword] = true;
                } elseif ($value === null || $value === false) {
                    unset($keywords[$keyword]);
                } else {
                    throw new MailSetException('invalidPatch', 'A keyword is set with true or removed with null.');
                }
                $keywordsChanged = true;
            } elseif ($path === 'mailboxIds') {
                if (! is_array($value)) {
                    throw MailSetException::invalid('mailboxIds must be an object.', ['mailboxIds']);
                }
                $mailboxes = array_filter($value, static fn (mixed $v): bool => $v === true);
                $mailboxChanged = true;
            } elseif (str_starts_with($path, 'mailboxIds/')) {
                $mailboxId = substr($path, 11);
                if ($value === true) {
                    $mailboxes[$mailboxId] = true;
                } else {
                    unset($mailboxes[$mailboxId]);
                }
                $mailboxChanged = true;
            } else {
                throw MailSetException::invalid('Only keywords, mailboxIds, snoozedUntil and sendAt can change.', [$path]);
            }
        }
        if ($mailboxChanged && array_key_exists('sendAt', $later)) {
            throw MailSetException::invalid('sendAt cannot change together with mailboxIds.', ['sendAt']);
        }
        if ($mailboxChanged && count($mailboxes) !== 1) {
            throw MailSetException::invalid('An Email is in exactly one mailbox.', ['mailboxIds']);
        }
        if ($keywordsChanged) {
            $this->writer->setKeywords($account, $row, array_map('strval', array_keys($keywords)));
        }
        if ($mailboxChanged) {
            $this->writer->move($account, $row->refresh(), $this->mailbox($account, (string) array_key_first($mailboxes)));
        }
        // Only once the rest of the patch is valid and done.
        if (array_key_exists('sendAt', $later)) {
            $this->scheduled->set($account, $username, $row->refresh(), $later['sendAt']);
        }
        if (array_key_exists('snoozedUntil', $later)) {
            $this->snoozes->set($account, $row, $later['snoozedUntil']);
        }
    }

    /** A UTCDate (RFC 8620 §1.4) as Unix seconds, or null. */
    private static function utcDate(mixed $value, string $property): ?int
    {
        if ($value === null) {
            return null;
        }
        if (! is_string($value) || preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/', $value) !== 1) {
            throw MailSetException::invalid($property.' must be a UTCDate or null.', [$property]);
        }
        $time = strtotime($value);
        if ($time === false) {
            throw MailSetException::invalid($property.' must be a UTCDate or null.', [$property]);
        }

        return $time;
    }

    private function row(MailAccount $account, ?string $id): MailMessage
    {
        $rowId = MailJmapIds::row(MailJmapIds::EMAIL, $id);
        $row = $rowId === null ? null : MailMessage::query()->where('account_id', $account->id)->find($rowId);
        if ($row === null) {
            throw new MailSetException('notFound', 'No such Email.');
        }

        return $row;
    }

    private function mailbox(MailAccount $account, string $id): MailMailbox
    {
        $rowId = MailJmapIds::row(MailJmapIds::MAILBOX, $this->creationIds->resolve($id));
        $mailbox = $rowId === null ? null : MailMailbox::query()->where('account_id', $account->id)->find($rowId);
        if ($mailbox === null) {
            throw MailSetException::invalid('No such mailbox.', ['mailboxIds']);
        }

        return $mailbox;
    }

    /**
     * @param  array<mixed>  $keywords
     * @return list<string>
     */
    private function keywordList(array $keywords): array
    {
        $out = [];
        foreach ($keywords as $keyword => $on) {
            if ($on !== true) {
                throw MailSetException::invalid('A keyword is set with true.', ['keywords']);
            }
            $out[] = (string) $keyword;
        }

        return $out;
    }

    /** @return array<string, mixed> */
    private function map(mixed $value, string $name): array
    {
        if ($value === null) {
            return [];
        }
        if (! is_array($value) || (array_is_list($value) && $value !== [])) {
            throw new JmapMethodException('invalidArguments', $name.' must be null or an object.');
        }

        return $value;
    }

    /** @return array<string, string> */
    public static function imapError(ImapException $e): array
    {
        return [
            'type' => $e->errorCode === ImapException::AUTH_FAILED ? 'forbidden' : 'serverFail',
            'description' => 'The mail server refused the change ('.$e->errorCode.').',
        ];
    }
}
