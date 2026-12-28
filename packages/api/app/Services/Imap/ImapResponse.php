<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * What the server said to one command: the untagged lines (literals inline,
 * without CRLF) and the text of the tagged OK after the status word.
 */
final readonly class ImapResponse
{
    /**
     * @param  list<string>  $untagged
     */
    public function __construct(
        public array $untagged,
        public string $tagged,
    ) {}

    /**
     * Arguments of the response code $name (RFC 3501 7.1), from the tagged
     * line or any untagged `* OK [...]`. `[APPENDUID 38505 3955]` gives
     * `38505 3955`; a code without arguments gives ''. Null when absent.
     */
    public function code(string $name): ?string
    {
        foreach ([$this->tagged, ...$this->untagged] as $index => $line) {
            $text = $index === 0 ? $line : (preg_match('/^\* (?:OK|NO|BAD) (.*)$/is', $line, $match) === 1 ? $match[1] : null);
            if ($text === null) {
                continue;
            }
            $found = self::codeIn($text, $name);
            if ($found !== null) {
                return $found;
            }
        }

        return null;
    }

    /** The bracketed code at the start of a status text, when it is $name. */
    public static function codeIn(string $text, string $name): ?string
    {
        if (preg_match('/^\[([A-Za-z0-9.\-]+)(?: ([^\]]*))?\]/', $text, $match) !== 1) {
            return null;
        }
        if (strcasecmp($match[1], $name) !== 0) {
            return null;
        }

        return trim($match[2] ?? '');
    }

    /** The name of the bracketed code at the start of a status text, upper-case. */
    public static function codeName(string $text): ?string
    {
        return preg_match('/^\[([A-Za-z0-9.\-]+)[ \]]/', $text, $match) === 1 ? strtoupper($match[1]) : null;
    }
}
