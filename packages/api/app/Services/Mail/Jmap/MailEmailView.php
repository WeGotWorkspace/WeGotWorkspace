<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailMessage;
use App\Services\Mail\Images\MailRemoteImageUrls;
use App\Services\Mail\Index\MailKeywords;
use App\Services\Mail\Index\MailThreading;
use App\Services\Mail\Mime\JmapBodyParts;
use App\Services\Mail\Mime\MimeParser;
use App\Services\Mail\Mime\MimePart;

/** RFC 8621 §4 Email objects: metadata from the index, body views from the raw message. */
final class MailEmailView
{
    public const META_PROPERTIES = [
        'id', 'blobId', 'threadId', 'mailboxIds', 'keywords', 'size', 'receivedAt', 'messageId', 'inReplyTo',
        'references', 'sender', 'from', 'to', 'cc', 'bcc', 'replyTo', 'subject', 'sentAt', 'hasAttachment', 'preview',
        // WGW: kept in our own tables ({@see \App\Services\Mail\Later\MailSnoozes}, MailScheduledSends).
        'snoozedUntil', 'sendAt',
    ];

    /** `remoteImages` is WGW: the remote image URLs of the HTML, signed for the proxy ({@see MailRemoteImageUrls}). */
    public const BODY_PROPERTIES = ['bodyStructure', 'bodyValues', 'textBody', 'htmlBody', 'attachments', 'headers', 'remoteImages'];

    public const DEFAULT_PROPERTIES = [...self::META_PROPERTIES, 'bodyValues', 'textBody', 'htmlBody', 'attachments'];

    /** @return array<string, mixed> */
    public static function meta(MailMessage $row): array
    {
        $id = MailJmapIds::id(MailJmapIds::EMAIL, $row->id);
        $ids = static function (?string $value): ?array {
            $list = MailThreading::ids($value);

            return $list === [] ? null : $list;
        };

        return [
            'id' => $id,
            'blobId' => 'mb-'.$id,
            'threadId' => MailJmapIds::id(MailJmapIds::THREAD, $row->thread_id),
            'mailboxIds' => [MailJmapIds::id(MailJmapIds::MAILBOX, $row->mailbox_id) => true],
            'keywords' => (object) MailKeywords::toJmap($row->keywords),
            'size' => $row->size,
            'receivedAt' => gmdate('Y-m-d\TH:i:s\Z', $row->received_at),
            'messageId' => $row->message_id !== null ? [$row->message_id] : null,
            'inReplyTo' => $ids($row->in_reply_to),
            'references' => $ids($row->references),
            'sender' => null,
            'from' => self::addresses($row->from_json),
            'to' => self::addresses($row->to_json),
            'cc' => self::addresses($row->cc_json),
            'bcc' => self::addresses($row->bcc_json),
            'replyTo' => self::addresses($row->reply_to_json),
            'subject' => $row->subject,
            'sentAt' => $row->sent_at !== null ? gmdate('Y-m-d\TH:i:s\Z', $row->sent_at) : null,
            'hasAttachment' => $row->has_attachment,
            'preview' => (string) $row->preview,
            'snoozedUntil' => null,
            'sendAt' => null,
        ];
    }

    /**
     * Body properties from the raw message.
     *
     * @param  array<string, mixed>  $args  Email/get arguments (fetch*BodyValues, maxBodyValueBytes)
     * @param  array<string, true>  $wanted
     * @return array<string, mixed>
     */
    public static function body(string $emailId, string $raw, array $args, array $wanted): array
    {
        $root = MimeParser::parse($raw);
        $parts = new JmapBodyParts($root);
        $out = [];
        $part = static fn (MimePart $p): array => self::part($emailId, $p);
        if (isset($wanted['bodyStructure'])) {
            $out['bodyStructure'] = self::structure($emailId, $root);
        }
        if (isset($wanted['textBody'])) {
            $out['textBody'] = array_map($part, $parts->textBody);
        }
        if (isset($wanted['htmlBody'])) {
            $out['htmlBody'] = array_map($part, $parts->htmlBody);
        }
        if (isset($wanted['attachments'])) {
            $out['attachments'] = array_map($part, $parts->attachments);
        }
        if (isset($wanted['headers'])) {
            $out['headers'] = array_map(static fn (array $f): array => ['name' => $f['name'], 'value' => ' '.$f['value']], $root->headers->fields);
        }
        if (isset($wanted['bodyValues'])) {
            $out['bodyValues'] = (object) self::bodyValues($parts, $args);
        }
        if (isset($wanted['remoteImages'])) {
            $html = '';
            foreach ($parts->htmlBody as $p) {
                $html .= $p->type === 'text/html' ? $p->text() : '';
            }
            $out['remoteImages'] = MailRemoteImageUrls::extract($html);
        }

        return $out;
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, array{value: string, isEncodingProblem: bool, isTruncated: bool}>
     */
    private static function bodyValues(JmapBodyParts $parts, array $args): array
    {
        $max = is_int($args['maxBodyValueBytes'] ?? null) && $args['maxBodyValueBytes'] > 0 ? $args['maxBodyValueBytes'] : null;
        $selected = [];
        $all = ($args['fetchAllBodyValues'] ?? false) === true;
        if ($all || ($args['fetchTextBodyValues'] ?? false) === true) {
            foreach ($parts->textBody as $p) {
                $selected[$p->partId] = $p;
            }
        }
        if ($all || ($args['fetchHTMLBodyValues'] ?? false) === true) {
            foreach ($parts->htmlBody as $p) {
                $selected[$p->partId] = $p;
            }
        }
        $values = [];
        foreach ($selected as $partId => $p) {
            if (! str_starts_with($p->type, 'text/')) {
                continue;
            }
            $text = $p->text();
            $truncated = false;
            if ($max !== null && strlen($text) > $max) {
                $text = mb_strcut($text, 0, $max, 'UTF-8');
                $truncated = true;
            }
            $values[$partId] = ['value' => $text, 'isEncodingProblem' => false, 'isTruncated' => $truncated];
        }

        return $values;
    }

    /** @return array<string, mixed> */
    private static function part(string $emailId, MimePart $part): array
    {
        return [
            'partId' => $part->partId,
            'blobId' => 'mb-'.$emailId.'-'.$part->partId,
            'size' => $part->size(),
            'name' => $part->name(),
            'type' => $part->type,
            'charset' => $part->charset(),
            'disposition' => $part->disposition(),
            'cid' => $part->cid(),
            'language' => null,
            'location' => null,
        ];
    }

    /** @return array<string, mixed> */
    private static function structure(string $emailId, MimePart $part): array
    {
        if (! $part->isMultipart()) {
            return self::part($emailId, $part);
        }

        return [
            'partId' => null,
            'blobId' => null,
            'size' => 0,
            'name' => null,
            'type' => $part->type,
            'charset' => null,
            'disposition' => null,
            'cid' => null,
            'language' => null,
            'location' => null,
            'subParts' => array_map(static fn (MimePart $c): array => self::structure($emailId, $c), $part->children),
        ];
    }

    /** @return list<array{name: ?string, email: string}>|null */
    private static function addresses(?string $json): ?array
    {
        if ($json === null) {
            return null;
        }
        $list = json_decode($json, true);

        return is_array($list) ? array_values($list) : null;
    }
}
