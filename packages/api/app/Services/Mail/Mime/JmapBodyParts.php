<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

/**
 * RFC 8621 §4.1.4 body views of a parsed message: textBody, htmlBody and
 * attachments by the spec's parseStructure algorithm, plus bodyValues.
 */
final class JmapBodyParts
{
    /** @var list<MimePart> */
    public array $textBody = [];

    /** @var list<MimePart> */
    public array $htmlBody = [];

    /** @var list<MimePart> */
    public array $attachments = [];

    /** @var array<string, MimePart> leaf parts by partId */
    public array $leaves = [];

    public function __construct(public readonly MimePart $root)
    {
        $this->walk([$root], 'mixed', false);
    }

    public function hasAttachment(): bool
    {
        foreach ($this->attachments as $part) {
            if ($part->disposition() !== 'inline' || $part->cid() === null) {
                return true;
            }
        }

        return false;
    }

    /** Plain-text preview: up to 256 characters from the first text body. */
    public function preview(): string
    {
        $part = $this->textBody[0] ?? $this->htmlBody[0] ?? null;
        if ($part === null) {
            return '';
        }
        $text = $part->text();
        if ($part->type === 'text/html' || HtmlText::looksLikeHtml($text)) {
            $text = HtmlText::toText($text);
        }

        return HtmlText::preview($text);
    }

    /** @param  list<MimePart>  $parts */
    private function walk(array $parts, string $multipartType, bool $inAlternative): void
    {
        $textLength = count($this->textBody);
        $htmlLength = count($this->htmlBody);
        foreach ($parts as $i => $part) {
            $isInline = $part->disposition() !== 'attachment'
                && (in_array($part->type, ['text/plain', 'text/html'], true) || str_starts_with($part->type, 'image/'));
            if ($part->isMultipart()) {
                $sub = substr($part->type, strlen('multipart/'));
                $this->walk($part->children, $sub, $inAlternative || $sub === 'alternative');

                continue;
            }
            $this->leaves[$part->partId] = $part;
            $isInlineText = $part->disposition() !== 'attachment'
                && in_array($part->type, ['text/plain', 'text/html'], true)
                && ($i === 0 || ($multipartType !== 'related' && $part->name() === null));
            if ($isInlineText) {
                if ($multipartType === 'alternative') {
                    if ($part->type === 'text/plain') {
                        $this->textBody[] = $part;
                    } else {
                        $this->htmlBody[] = $part;
                    }

                    continue;
                }
                if ($inAlternative) {
                    if ($part->type === 'text/plain') {
                        $this->textBody[] = $part;
                    } else {
                        $this->htmlBody[] = $part;
                    }

                    continue;
                }
                $this->textBody[] = $part;
                $this->htmlBody[] = $part;

                continue;
            }
            $this->attachments[] = $part;
            if ($isInline && ($multipartType === 'mixed' || $multipartType === 'alternative') && str_starts_with($part->type, 'image/') && ! $inAlternative) {
                $this->textBody[] = $part;
                $this->htmlBody[] = $part;
            }
        }
        if ($multipartType === 'alternative') {
            // A missing alternative takes the other's parts (RFC 8621 parseStructure).
            if (count($this->textBody) === $textLength && count($this->htmlBody) > $htmlLength) {
                array_push($this->textBody, ...array_slice($this->htmlBody, $htmlLength));
            }
            if (count($this->htmlBody) === $htmlLength && count($this->textBody) > $textLength) {
                array_push($this->htmlBody, ...array_slice($this->textBody, $textLength));
            }
        }
    }
}
