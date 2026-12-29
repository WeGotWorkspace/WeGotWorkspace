<?php

declare(strict_types=1);

namespace App\Services\Mail\Index;

use App\Models\MailAccount;
use App\Models\MailMailbox;
use App\Models\MailMessage;
use App\Services\Imap\ImapClient;
use App\Services\Imap\ImapMessageMeta;
use App\Services\Imap\MailHeaders;
use App\Services\Mail\Mime\HtmlText;
use App\Services\Mail\Mime\JmapBodyParts;
use App\Services\Mail\Mime\MailAddressList;
use App\Services\Mail\Mime\MimeHeaderValue;
use App\Services\Mail\Mime\MimeParser;

/**
 * Adds message rows for new UIDs of a selected folder: flags, envelope and
 * a preview from the first bytes of the body. Bodies are never stored.
 */
class MailMessageIndexer
{
    public const HEADER_FIELDS = [
        'MESSAGE-ID', 'IN-REPLY-TO', 'REFERENCES', 'SUBJECT', 'FROM', 'TO', 'CC', 'BCC', 'REPLY-TO', 'DATE', 'CONTENT-TYPE',
    ];

    private const CHUNK = 200;

    private const PREVIEW_BYTES = 6144;

    public function __construct(
        private readonly MailChangeLog $log,
        private readonly MailThreading $threading,
    ) {}

    /**
     * Index $uids of the selected $mailbox (ascending, so roots come before replies).
     *
     * @param  list<int>  $uids
     * @return int rows added
     */
    public function index(MailAccount $account, ImapClient $client, MailMailbox $mailbox, array $uids): int
    {
        $added = 0;
        sort($uids);
        foreach (array_chunk($uids, self::CHUNK) as $chunk) {
            $set = implode(',', $chunk);
            $metas = $client->fetchMeta($set, self::HEADER_FIELDS)->messages;
            $heads = $client->textHeads(array_keys($metas), self::PREVIEW_BYTES);
            foreach ($chunk as $uid) {
                $meta = $metas[$uid] ?? null;
                if ($meta === null || $meta->hasFlag('\\Deleted')) {
                    continue;
                }
                if (MailMessage::query()->where('mailbox_id', $mailbox->id)->where('uid', $uid)->exists()) {
                    continue;
                }
                $this->add($account, $mailbox, $meta, $heads[$uid] ?? '');
                $added++;
            }
        }

        return $added;
    }

    private function add(MailAccount $account, MailMailbox $mailbox, ImapMessageMeta $meta, string $head): void
    {
        $headers = $meta->headers ?? new MailHeaders([]);
        $messageId = MailThreading::ids($headers->first('message-id'))[0] ?? null;
        $references = MailThreading::ids(implode(' ', $headers->all('references')));
        $inReplyTo = MailThreading::ids($headers->first('in-reply-to'));
        $thread = $this->threading->threadFor($account, $messageId, $references, $inReplyTo);
        [$preview, $hasAttachment] = self::preview((string) ($headers->first('content-type') ?? 'text/plain'), $head);
        $subject = MimeHeaderValue::decodeWords((string) $headers->first('subject'));
        $from = MailAddressList::parse($headers->first('from'));
        $to = MailAddressList::parse($headers->first('to'));
        $cc = MailAddressList::parse($headers->first('cc'));
        $date = $headers->first('date');
        $sentAt = $date !== null ? strtotime($date) : false;
        $receivedAt = $meta->internalDate?->getTimestamp() ?? ($sentAt !== false ? $sentAt : time());

        $row = MailMessage::query()->create([
            'account_id' => $account->id,
            'mailbox_id' => $mailbox->id,
            'uid' => $meta->uid,
            'thread_id' => $thread['id'],
            'message_id' => $messageId !== null ? mb_strcut($messageId, 0, 255) : null,
            'in_reply_to' => self::joinIds($inReplyTo),
            'references' => self::joinIds($references),
            'subject' => mb_substr($subject, 0, 2000),
            'from_json' => self::json($from),
            'to_json' => self::json($to),
            'cc_json' => self::json($cc),
            'bcc_json' => self::json(MailAddressList::parse($headers->first('bcc'))),
            'reply_to_json' => self::json(MailAddressList::parse($headers->first('reply-to'))),
            'sent_at' => $sentAt !== false ? $sentAt : null,
            'received_at' => $receivedAt,
            'size' => $meta->size ?? 0,
            'keywords' => json_encode(MailKeywords::fromFlags($meta->flags)),
            'modseq' => $meta->modSeq,
            'has_attachment' => $hasAttachment,
            'preview' => $preview,
            'search_text' => mb_strtolower(mb_substr(implode(' ', [
                $subject,
                ...array_map(static fn (array $a): string => ($a['name'] ?? '').' '.$a['email'], [...$from, ...$to, ...$cc]),
                $preview,
            ]), 0, 4000)),
        ]);
        $this->log->record($account, MailChangeLog::EMAIL, $row->id, MailChangeLog::CREATED);
        if (! $thread['created']) {
            $this->log->record($account, MailChangeLog::THREAD, $thread['id'], MailChangeLog::UPDATED);
        }
    }

    /**
     * Preview text and has-attachment guess from the Content-Type and the
     * first bytes of the body.
     *
     * @return array{string, bool}
     */
    public static function preview(string $contentType, string $head): array
    {
        $type = strtolower(trim(explode(';', $contentType, 2)[0]));
        $part = MimeParser::parse('Content-Type: '.$contentType."\r\n\r\n".$head);
        $parts = new JmapBodyParts($part);
        $preview = $parts->preview();
        if ($preview === '' && str_starts_with($type, 'text/')) {
            $preview = HtmlText::preview($type === 'text/html' ? HtmlText::toText($head) : $head);
        }
        $hasAttachment = $type === 'multipart/mixed' || $parts->hasAttachment()
            || ($type !== '' && ! str_starts_with($type, 'text/') && ! str_starts_with($type, 'multipart/'));

        return [$preview, $hasAttachment];
    }

    /** @param  list<string>  $ids */
    private static function joinIds(array $ids): ?string
    {
        return $ids === [] ? null : mb_strcut(implode(' ', array_map(static fn (string $id): string => '<'.$id.'>', $ids)), 0, 60000);
    }

    /** @param  list<array{name: ?string, email: string}>  $addresses */
    private static function json(array $addresses): ?string
    {
        return $addresses === [] ? null : (string) json_encode(array_slice($addresses, 0, 100), JSON_UNESCAPED_UNICODE);
    }
}
