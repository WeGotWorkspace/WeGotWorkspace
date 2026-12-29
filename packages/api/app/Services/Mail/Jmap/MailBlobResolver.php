<?php

declare(strict_types=1);

namespace App\Services\Mail\Jmap;

use App\Models\MailAccount;
use App\Models\MailMessage;
use App\Services\Imap\ImapException;
use App\Services\Jmap\Blobs\BlobContent;
use App\Services\Mail\Mime\JmapBodyParts;
use App\Services\Mail\Mime\MimeParser;

/**
 * `mb-` blobs of a mail account (#401): `mb-e<n>` is the whole message
 * (message/rfc822), `mb-e<n>-<partId>` one decoded part. Read from IMAP on
 * each download; nothing is stored.
 */
class MailBlobResolver
{
    public function __construct(private readonly MailMessageSource $source) {}

    public function resolve(MailAccount $account, string $blobId): ?BlobContent
    {
        if (preg_match('/^mb-(e[1-9]\d{0,17})(?:-(\d{1,4}(?:\.\d{1,4}){0,15}))?$/', $blobId, $m) !== 1) {
            return null;
        }
        $row = MailMessage::query()->where('account_id', $account->id)->find(MailJmapIds::row(MailJmapIds::EMAIL, $m[1]));
        if ($row === null) {
            return null;
        }
        try {
            $raw = $this->source->raw($account, $row);
        } catch (ImapException) {
            return null;
        }
        if ($raw === null) {
            return null;
        }
        $partId = $m[2] ?? '';
        if ($partId === '') {
            return BlobContent::fromString($raw, 'message/rfc822');
        }
        $part = (new JmapBodyParts(MimeParser::parse($raw)))->leaves[$partId] ?? null;

        return $part === null ? null : BlobContent::fromString($part->decodedBytes(), $part->type);
    }
}
