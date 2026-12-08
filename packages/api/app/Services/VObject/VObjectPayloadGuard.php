<?php

declare(strict_types=1);

namespace App\Services\VObject;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Facades\Log;
use Sabre\VObject\Component;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VCard;
use Sabre\VObject\Property;
use Sabre\VObject\Reader;

/**
 * Domain limits for ICS/vCard blobs before Sabre VObject parse (DoS hardening).
 */
final class VObjectPayloadGuard
{
    /**
     * Byte cap for an ordinary card: 2 MiB, so a contact photo of a few MB
     * as base64 fits. Group cards use {@see MAX_GROUP_VCARD_BYTES}.
     */
    public const MAX_VCARD_BYTES = 2_097_152;

    public const MAX_ICS_BYTES = 524_288;

    /**
     * Whole-body cap for a Calendar or Tasks ICS import. Both imports read it
     * through {@see assertIcsImportSize()}, so raising it (#931) applies to both.
     */
    public const MAX_ICS_IMPORT_BYTES = self::MAX_ICS_BYTES;

    /** VEVENT + VTODO + VALARM combined per iCalendar object. */
    public const MAX_ICALENDAR_COMPONENTS = 64;

    public const MAX_VCARD_PROPERTIES = 512;

    /**
     * Byte cap for a group card. A real Apple export keeps every contact as a
     * member line of one group card (17,478 members, 1.29 MB), so a group may
     * be larger than a person; 4 MiB holds about 60,000 member lines. The
     * member lines do not count toward {@see MAX_VCARD_PROPERTIES}. Every other
     * card keeps the two caps above. This is the only place the group limits live.
     */
    public const MAX_GROUP_VCARD_BYTES = 4_194_304;

    /**
     * Ceiling on member lines of a group card, checked before the parse so a 4 MiB
     * card of tiny member lines stays inside memory_limit (with their parameters
     * bounded by {@see MAX_VCARD_PARAMETER_TOKENS}). Real exports hold about 60,000.
     */
    public const MAX_GROUP_MEMBER_LINES = 100_000;

    /**
     * Ceiling on the parameter tokens Sabre's property regex matches, summed over a
     * whole card. Sabre builds a match array per token and an object per parameter,
     * so the byte cap alone lets a 2 MiB line of `;a=b` exhaust memory_limit.
     * Member lines without parameters add 0.
     */
    public const MAX_VCARD_PARAMETER_TOKENS = 8_192;

    /**
     * Ceiling on `,`, `;` and `\` in property values, summed over a whole card.
     * Sabre's MimeDir::unescapeValue preg_splits a text or URI value into one array
     * element per segment, so a 2 MiB value of `a,` would hold millions of elements.
     * Parameters are bounded by {@see MAX_VCARD_PARAMETER_TOKENS}; this bounds values.
     */
    public const MAX_VCARD_VALUE_DELIMITERS = 100_000;

    /** Member lines of a group card, left out of the property count. */
    private const GROUP_MEMBER_PROPERTIES = ['X-ADDRESSBOOKSERVER-MEMBER', 'MEMBER'];

    /** Stable error code for component/property complexity caps (HTTP 400). */
    public const ERROR_PAYLOAD_TOO_COMPLEX = 'payload_too_complex';

    /** Stable error code for serialized size caps (HTTP 413). */
    public const ERROR_PAYLOAD_TOO_LARGE = 'payload_too_large';

    public function readVCard(string $vcard, string $domain = 'contacts', string $logLevel = 'warning'): VCard
    {
        $isGroup = self::isGroupVCard($vcard);
        $this->assertVCardSize($vcard, $domain, $logLevel, $isGroup);
        $this->assertVCardLineCounts($vcard, $isGroup, $domain, $logLevel);
        $this->assertVCardParameterTokens($vcard, $domain, $logLevel);

        try {
            $document = Reader::read($vcard, self::hasSoftWrappedQuotedPrintable($vcard) ? Reader::OPTION_FORGIVING : 0);
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'Invalid vCard payload.', 'bad_request');
        }

        if (! $document instanceof VCard) {
            throw new ApiHttpException(400, 'Input is not a vCard document.', 'bad_request');
        }
        self::decodeQuotedPrintableCharsets($document);

        $this->assertVCardPropertyCount($document, $isGroup, $domain, $logLevel);

        return $document;
    }

    /**
     * Apple and Microsoft exports soft-wrap quoted-printable values (the line
     * ends in `=`) without the folding space, and VObject joins those only in
     * forgiving mode. Forgiving mode is used for such cards alone, and it applies to
     * the whole card: every other card is read strictly, so a malformed line
     * stays a 400 there.
     */
    private static function hasSoftWrappedQuotedPrintable(string $vcard): bool
    {
        return preg_match('/^[^:\r\n]*;ENCODING=QUOTED-PRINTABLE[^:\r\n]*:[^\r\n]*=\r?$/mi', $vcard) === 1;
    }

    /**
     * VObject decodes quoted-printable bytes but leaves them in the card's
     * charset, so a Latin-1 value reaches the converter as invalid UTF-8. Turn
     * those values into UTF-8: the property's CHARSET when it names one, else
     * Windows-1252 for bytes that are not UTF-8.
     */
    private static function decodeQuotedPrintableCharsets(VCard $document): void
    {
        foreach ($document->children() as $property) {
            if (! $property instanceof Property
                || strtoupper((string) ($property['ENCODING'] ?? '')) !== 'QUOTED-PRINTABLE') {
                continue;
            }
            $charset = strtoupper(trim((string) ($property['CHARSET'] ?? '')));
            $parts = array_map(static fn (mixed $part): mixed => is_string($part) ? self::toUtf8($part, $charset) : $part, $property->getParts());
            $property->setParts($parts);
            // The value is UTF-8 now; a stale CHARSET would mislabel it when the card is serialized.
            unset($property['CHARSET']);
        }
    }

    private static function toUtf8(string $value, string $charset): string
    {
        if (in_array($charset, ['UTF-8', 'UTF8'], true) || ($charset === '' && mb_check_encoding($value, 'UTF-8'))) {
            return $value;
        }
        try {
            return mb_convert_encoding($value, 'UTF-8', $charset === '' ? 'Windows-1252' : $charset) ?: $value;
        } catch (\ValueError) {
            // A charset PHP does not know.
            return mb_convert_encoding($value, 'UTF-8', 'Windows-1252') ?: $value;
        }
    }

    public function readICalendar(string $ics, string $domain = 'calendars', string $logLevel = 'warning'): VCalendar
    {
        $this->assertIcsSize($ics, $domain, $logLevel);

        try {
            $document = Reader::read($ics);
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'Invalid iCalendar payload.', 'bad_request');
        }

        if (! $document instanceof VCalendar) {
            throw new ApiHttpException(400, 'Input is not an iCalendar document.', 'bad_request');
        }

        $this->assertICalendarComponentCount($document, $domain, $logLevel);

        return $document;
    }

    /**
     * Remote ICS / webcal feeds are size-capped but may contain more VEVENTs
     * than a user-uploaded object (holiday / team calendars).
     */
    public function readICalendarFeed(string $ics, string $domain = 'calendars'): VCalendar
    {
        $this->assertIcsSize($ics, $domain);

        try {
            $document = Reader::read($ics);
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'Invalid iCalendar payload.', 'bad_request');
        }

        if (! $document instanceof VCalendar) {
            throw new ApiHttpException(400, 'Input is not an iCalendar document.', 'bad_request');
        }

        return $document;
    }

    /** A group card: Apple's `X-ADDRESSBOOKSERVER-KIND:group` or RFC 6350 `KIND:group`. */
    private static function isGroupVCard(string $vcard): bool
    {
        return preg_match('/^(?:X-ADDRESSBOOKSERVER-)?KIND(?:;[^:\r\n]*)?:[ \t]*group[ \t]*\r?$/mi', $vcard) === 1;
    }

    public function assertVCardSize(string $vcard, string $domain = 'contacts', string $logLevel = 'warning', ?bool $isGroup = null): void
    {
        $bytes = strlen($vcard);
        $limit = ($isGroup ?? self::isGroupVCard($vcard)) ? self::MAX_GROUP_VCARD_BYTES : self::MAX_VCARD_BYTES;
        if ($bytes <= $limit) {
            return;
        }

        $this->logRejectedPayload($domain, 'vcard', $bytes, $limit, $logLevel);

        throw new ApiHttpException(
            413,
            'vCard payload exceeds the maximum allowed size of '.$limit.' bytes.',
            self::ERROR_PAYLOAD_TOO_LARGE,
        );
    }

    public function assertIcsSize(string $ics, string $domain = 'calendars', string $logLevel = 'warning'): void
    {
        $this->assertIcsBytesWithin($ics, self::MAX_ICS_BYTES, $domain, $logLevel);
    }

    /** Whole-body check for an ICS import request (Calendar and Tasks). */
    public function assertIcsImportSize(string $ics, string $domain): void
    {
        $this->assertIcsBytesWithin($ics, self::MAX_ICS_IMPORT_BYTES, $domain, 'warning');
    }

    private function assertIcsBytesWithin(string $ics, int $limit, string $domain, string $logLevel): void
    {
        $bytes = strlen($ics);
        if ($bytes <= $limit) {
            return;
        }

        $this->logRejectedPayload($domain, 'ics', $bytes, $limit, $logLevel);

        throw new ApiHttpException(
            413,
            'iCalendar payload exceeds the maximum allowed size of '.$limit.' bytes.',
            self::ERROR_PAYLOAD_TOO_LARGE,
        );
    }

    public static function isPayloadBoundError(ApiHttpException $e): bool
    {
        $code = $e->errorCode();

        return $code === self::ERROR_PAYLOAD_TOO_LARGE
            || $code === self::ERROR_PAYLOAD_TOO_COMPLEX;
    }

    /**
     * Cheap line scan before Reader::read, which holds every property in memory:
     * the byte cap alone allows hundreds of thousands of one-byte properties.
     */
    private function assertVCardLineCounts(string $vcard, bool $isGroup, string $domain, string $logLevel): void
    {
        $logical = (int) preg_match_all('/^[^ \t\r\n]/m', $vcard);
        $frame = (int) preg_match_all('/^(?:BEGIN|END):/mi', $vcard);
        $members = $isGroup ? (int) preg_match_all('/^(?:X-ADDRESSBOOKSERVER-MEMBER|MEMBER)[;:]/mi', $vcard) : 0;

        if ($members > self::MAX_GROUP_MEMBER_LINES) {
            $this->logRejectedPayload($domain, 'vcard_members', $members, self::MAX_GROUP_MEMBER_LINES, $logLevel);

            throw new ApiHttpException(
                400,
                'vCard exceeds the maximum allowed member count of '.self::MAX_GROUP_MEMBER_LINES.'.',
                self::ERROR_PAYLOAD_TOO_COMPLEX,
            );
        }

        $properties = $logical - $frame - $members;
        if ($properties > self::MAX_VCARD_PROPERTIES) {
            $this->logRejectedPayload($domain, 'vcard_properties', $properties, self::MAX_VCARD_PROPERTIES, $logLevel);

            throw new ApiHttpException(
                400,
                'vCard exceeds the maximum allowed property count of '.self::MAX_VCARD_PROPERTIES.'.',
                self::ERROR_PAYLOAD_TOO_COMPLEX,
            );
        }
    }

    /**
     * Counts what Sabre's property regex matches, on lines split and unfolded as
     * `MimeDir::readLine` does; see {@see MAX_VCARD_PARAMETER_TOKENS}. Without a
     * matches argument, preg_match_all counts without building the arrays.
     */
    private function assertVCardParameterTokens(string $vcard, string $domain, string $logLevel): void
    {
        // Same regex as MimeDir::readProperty (forgiving mode only widens the skipped name token, so the count is the same).
        $regex = '/
            ^(?P<name> [A-Z0-9\-\.]+ ) (?=[;:]) (*SKIP)(*FAIL)
            |
            (?<=:)(?P<propValue> .+)$ (*SKIP)(*FAIL)
            |
            ;(?P<paramName> [A-Z0-9\-]+) (?=[=;:])
            |
            (=|,)(?P<paramValue>
                (?: [^";:,]*) |
                \"(?: [^"]+)\"
            ) (?=[;:,])
            /xi';

        // Same alternatives, but only the value span (after the colon ending the head) succeeds.
        $valueRegex = '/
            ^(?P<name> [A-Z0-9\-\.]+ ) (?=[;:]) (*SKIP)(*FAIL)
            |
            (?<=:)(?P<propValue> .+)$
            |
            ;(?P<paramName> [A-Z0-9\-]+) (?=[=;:]) (*SKIP)(*FAIL)
            |
            (=|,)(?P<paramValue>
                (?: [^";:,]*) |
                \"(?: [^"]+)\"
            ) (?=[;:,]) (*SKIP)(*FAIL)
            /xi';

        $tokens = 0;
        $delimiters = 0;
        $failed = false;
        $countLine = function (string $line) use ($regex, $valueRegex, &$tokens, &$delimiters, &$failed): void {
            $n = preg_match_all($regex, $line);
            if ($n === false) {
                $failed = true;

                return;
            }
            // The name and value alternatives consume text but fail, so only parameter tokens count.
            $tokens += $n;

            $found = preg_match($valueRegex, $line, $m);
            if ($found === false) {
                $failed = true;

                return;
            }
            if ($found === 1) {
                $value = $m['propValue'];
                $delimiters += substr_count($value, ',') + substr_count($value, ';') + substr_count($value, '\\');
            }
        };

        $current = null;
        foreach (explode("\n", $vcard) as $raw) {
            $line = rtrim($raw, "\r\n");
            if ($line !== '' && $current !== null && ($line[0] === ' ' || $line[0] === "\t")) {
                $current .= substr($line, 1);

                continue;
            }
            if ($current !== null) {
                $countLine($current);
            }
            $current = $line === '' ? null : $line;
            if ($failed || $tokens > self::MAX_VCARD_PARAMETER_TOKENS || $delimiters > self::MAX_VCARD_VALUE_DELIMITERS) {
                break;
            }
        }
        if ($current !== null && ! $failed && $tokens <= self::MAX_VCARD_PARAMETER_TOKENS && $delimiters <= self::MAX_VCARD_VALUE_DELIMITERS) {
            $countLine($current);
        }

        if (! $failed && $tokens <= self::MAX_VCARD_PARAMETER_TOKENS && $delimiters <= self::MAX_VCARD_VALUE_DELIMITERS) {
            return;
        }

        if (! $failed && $tokens <= self::MAX_VCARD_PARAMETER_TOKENS) {
            $this->logRejectedPayload($domain, 'vcard_value_delimiters', $delimiters, self::MAX_VCARD_VALUE_DELIMITERS, $logLevel);

            throw new ApiHttpException(
                400,
                'vCard exceeds the maximum allowed value delimiter count of '.self::MAX_VCARD_VALUE_DELIMITERS.'.',
                self::ERROR_PAYLOAD_TOO_COMPLEX,
            );
        }

        $this->logRejectedPayload($domain, 'vcard_parameter_tokens', $tokens, self::MAX_VCARD_PARAMETER_TOKENS, $logLevel);

        throw new ApiHttpException(
            400,
            'vCard exceeds the maximum allowed parameter count of '.self::MAX_VCARD_PARAMETER_TOKENS.'.',
            self::ERROR_PAYLOAD_TOO_COMPLEX,
        );
    }

    private function assertVCardPropertyCount(VCard $document, bool $isGroup, string $domain, string $logLevel): void
    {
        $count = 0;
        foreach ($document->children() as $property) {
            if ($isGroup && in_array(strtoupper((string) $property->name), self::GROUP_MEMBER_PROPERTIES, true)) {
                continue;
            }
            $count++;
        }
        if ($count <= self::MAX_VCARD_PROPERTIES) {
            return;
        }

        $this->logRejectedPayload($domain, 'vcard_properties', $count, self::MAX_VCARD_PROPERTIES, $logLevel);

        throw new ApiHttpException(
            400,
            'vCard exceeds the maximum allowed property count of '.self::MAX_VCARD_PROPERTIES.'.',
            self::ERROR_PAYLOAD_TOO_COMPLEX,
        );
    }

    private function assertICalendarComponentCount(VCalendar $document, string $domain, string $logLevel): void
    {
        $count = $this->countNestedICalendarComponents($document);
        if ($count <= self::MAX_ICALENDAR_COMPONENTS) {
            return;
        }

        $this->logRejectedPayload($domain, 'ics_components', $count, self::MAX_ICALENDAR_COMPONENTS, $logLevel);

        throw new ApiHttpException(
            400,
            'iCalendar exceeds the maximum allowed component count of '.self::MAX_ICALENDAR_COMPONENTS.'.',
            self::ERROR_PAYLOAD_TOO_COMPLEX,
        );
    }

    /**
     * Combined nested count of VEVENT, VTODO, and VALARM only.
     * VTIMEZONE / STANDARD / DAYLIGHT are ignored.
     */
    private function countNestedICalendarComponents(Component $component): int
    {
        $count = 0;
        foreach ($component->children() as $child) {
            if (! $child instanceof Component) {
                continue;
            }
            $name = strtoupper((string) $child->name);
            if ($name === 'VEVENT' || $name === 'VTODO' || $name === 'VALARM') {
                $count++;
            }
            if ($name === 'VEVENT' || $name === 'VTODO' || $name === 'VCALENDAR') {
                $count += $this->countNestedICalendarComponents($child);
            }
        }

        return $count;
    }

    private function logRejectedPayload(
        string $domain,
        string $kind,
        int $actual,
        int $limit,
        string $logLevel = 'warning',
    ): void {
        $payload = [
            'domain' => $domain,
            'kind' => $kind,
            'actual' => $actual,
            'limit' => $limit,
        ];

        try {
            if ($logLevel === 'debug') {
                Log::debug('vobject_payload_rejected', $payload);
            } else {
                Log::warning('vobject_payload_rejected', $payload);
            }
        } catch (\Throwable) {
            // Logging is optional outside the Laravel container (e.g. unit tests).
        }
    }
}
