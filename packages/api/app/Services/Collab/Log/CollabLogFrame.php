<?php

declare(strict_types=1);

namespace App\Services\Collab\Log;

use App\Exceptions\ApiHttpException;
use App\Services\Collab\FramedPayload;

/**
 * The framed bodies of the collab log routes (#2446), on the shared
 * collaboration frame `[uint16 headerLen][JSON header][tail]`.
 *
 * Request (append, fold, compact): the tail is the Yjs part (`yjsLen`), then
 * the optional text part (`textLen`). A text part needs `textMatch`, the
 * content tag the client last saw. Text fields may add `title`.
 *
 * Response (load, archive): the tail is the base (`baseLen`), then each log
 * entry in seq order (`entries`, their lengths).
 *
 * Every length is checked against the received tail before a byte is used,
 * and the Yjs and text parts against their caps before anything is written.
 */
final class CollabLogFrame
{
    public const EPOCH_PATTERN = '/^e(0|[0-9a-f]{16})$/';

    /**
     * @param  string  $epoch  the epoch the client is on
     * @param  string|null  $text  null when the request carries no text
     * @param  array<string, mixed>  $header  the whole header, for the route's own fields
     */
    private function __construct(
        public readonly string $epoch,
        public readonly string $yjs,
        public readonly ?string $text,
        public readonly ?string $textMatch,
        public readonly ?string $title,
        public readonly array $header,
    ) {}

    /**
     * @param  int  $maxYjs  per-request cap on the Yjs part (413 `$yjsCode`)
     * @param  int  $maxText  cap on the text part (413 `markdown_too_large`)
     */
    public static function parse(string $body, int $maxYjs, string $yjsCode, int $maxText): self
    {
        $framed = FramedPayload::decode($body);
        $header = $framed['header'];
        $tail = $framed['tail'];
        $epoch = $header['epoch'] ?? null;
        if (! is_string($epoch) || preg_match(self::EPOCH_PATTERN, $epoch) !== 1) {
            self::invalid();
        }
        $yjsLen = (int) self::length($header, 'yjsLen', true);
        $textLen = self::length($header, 'textLen', false);
        if ($yjsLen + ($textLen ?? 0) !== strlen($tail)) {
            self::invalid();
        }
        if ($yjsLen > $maxYjs) {
            throw new CollabLogProblem(413, $yjsCode, sprintf('The Yjs part may be at most %d bytes.', $maxYjs));
        }
        if ($textLen !== null && $textLen > $maxText) {
            throw new CollabLogProblem(413, 'markdown_too_large', sprintf('The text part may be at most %d bytes.', $maxText));
        }
        $textMatch = $header['textMatch'] ?? null;
        if ($textLen !== null && (! is_string($textMatch) || $textMatch === '')) {
            self::invalid();
        }
        $title = $header['title'] ?? null;
        if ($title !== null && ! is_string($title)) {
            self::invalid();
        }

        return new self(
            $epoch,
            substr($tail, 0, $yjsLen),
            $textLen === null ? null : substr($tail, $yjsLen, $textLen),
            $textLen === null ? null : (string) $textMatch,
            $title,
            $header,
        );
    }

    /** A non-negative integer header field, or null when optional and absent. */
    public function int(string $key, bool $required): ?int
    {
        return self::length($this->header, $key, $required);
    }

    /** An epoch id header field, or null when optional and absent. */
    public function epochField(string $key): ?string
    {
        if (! array_key_exists($key, $this->header)) {
            return null;
        }
        $value = $this->header[$key];
        if (! is_string($value) || preg_match(self::EPOCH_PATTERN, $value) !== 1) {
            self::invalid();
        }

        return $value;
    }

    /**
     * @param  array<string, mixed>  $header
     * @param  list<string>  $entries
     */
    public static function encode(array $header, string $base, array $entries): string
    {
        $header['baseLen'] = strlen($base);
        $header['entries'] = array_map('strlen', $entries);
        $json = json_encode($header, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        if (strlen($json) > 0xFFFF) {
            throw new \LengthException('Collab log frame header too large.');
        }

        return pack('n', strlen($json)).$json.$base.implode('', $entries);
    }

    /**
     * @param  array<string, mixed>  $header
     */
    private static function length(array $header, string $key, bool $required): ?int
    {
        if (! array_key_exists($key, $header) || $header[$key] === null) {
            if ($required) {
                self::invalid();
            }

            return null;
        }
        $value = $header[$key];
        if (! is_int($value) || $value < 0) {
            self::invalid();
        }

        return $value;
    }

    private static function invalid(): never
    {
        throw new ApiHttpException(400, FramedPayload::INVALID_BODY_MESSAGE, 'invalid_body');
    }
}
