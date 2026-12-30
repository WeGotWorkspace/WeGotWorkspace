<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

use App\Services\Imap\MailHeaders;

/**
 * One MIME part of a parsed message. `partId` follows IMAP section numbers
 * ("1", "1.2"); a multipart container has children and no body.
 */
final class MimePart
{
    /** @var list<MimePart> */
    public array $children = [];

    /**
     * @param  array<string, string>  $params  Content-Type parameters, lower-case names
     */
    public function __construct(
        public readonly string $partId,
        public readonly MailHeaders $headers,
        public readonly string $type,
        public readonly array $params,
        public readonly string $rawBody,
    ) {}

    public function isMultipart(): bool
    {
        return str_starts_with($this->type, 'multipart/');
    }

    public function charset(): ?string
    {
        $charset = $this->params['charset'] ?? null;

        return $charset !== null && $charset !== '' ? strtolower($charset) : (str_starts_with($this->type, 'text/') ? 'us-ascii' : null);
    }

    public function disposition(): ?string
    {
        $value = $this->headers->first('content-disposition');
        if ($value === null) {
            return null;
        }
        $kind = strtolower(trim(explode(';', $value, 2)[0]));

        return $kind !== '' ? $kind : null;
    }

    public function name(): ?string
    {
        $disposition = MimeHeaderValue::params((string) $this->headers->first('content-disposition'));
        $name = $disposition['filename'] ?? $this->params['name'] ?? null;

        return $name !== null && $name !== '' ? MimeHeaderValue::decodeWords($name) : null;
    }

    public function cid(): ?string
    {
        $cid = $this->headers->first('content-id');
        if ($cid === null) {
            return null;
        }
        $cid = trim($cid, " \t<>");

        return $cid !== '' ? $cid : null;
    }

    public function transferEncoding(): string
    {
        return strtolower(trim((string) $this->headers->first('content-transfer-encoding')));
    }

    /** The decoded bytes (transfer encoding removed, charset untouched). */
    public function decodedBytes(): string
    {
        return match ($this->transferEncoding()) {
            'base64' => (string) base64_decode(preg_replace('/[^A-Za-z0-9+\/=]/', '', $this->rawBody) ?? '', false),
            'quoted-printable' => quoted_printable_decode($this->rawBody),
            default => $this->rawBody,
        };
    }

    /** Decoded text in UTF-8, with invalid bytes replaced. */
    public function text(): string
    {
        return MimeHeaderValue::toUtf8($this->decodedBytes(), $this->charset());
    }

    /** Approximate decoded size, for JMAP `size`. */
    public function size(): int
    {
        return match ($this->transferEncoding()) {
            'base64' => (int) floor(strlen(preg_replace('/[^A-Za-z0-9+\/]/', '', $this->rawBody) ?? '') * 3 / 4),
            default => strlen($this->rawBody),
        };
    }
}
