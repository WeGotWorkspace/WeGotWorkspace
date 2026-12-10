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
    /** 512 KiB — aligned with docs collaboration markdown cap order-of-magnitude. */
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

    /** Stable error code for component/property complexity caps (HTTP 400). */
    public const ERROR_PAYLOAD_TOO_COMPLEX = 'payload_too_complex';

    /** Stable error code for serialized size caps (HTTP 413). */
    public const ERROR_PAYLOAD_TOO_LARGE = 'payload_too_large';

    public function readVCard(string $vcard, string $domain = 'contacts', string $logLevel = 'warning'): VCard
    {
        $this->assertVCardSize($vcard, $domain, $logLevel);

        try {
            $document = Reader::read($vcard, self::hasSoftWrappedQuotedPrintable($vcard) ? Reader::OPTION_FORGIVING : 0);
        } catch (\Throwable) {
            throw new ApiHttpException(400, 'Invalid vCard payload.', 'bad_request');
        }

        if (! $document instanceof VCard) {
            throw new ApiHttpException(400, 'Input is not a vCard document.', 'bad_request');
        }
        self::decodeQuotedPrintableCharsets($document);

        $this->assertVCardPropertyCount($document, $domain, $logLevel);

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

    public function assertVCardSize(string $vcard, string $domain = 'contacts', string $logLevel = 'warning'): void
    {
        $bytes = strlen($vcard);
        if ($bytes <= self::MAX_VCARD_BYTES) {
            return;
        }

        $this->logRejectedPayload($domain, 'vcard', $bytes, self::MAX_VCARD_BYTES, $logLevel);

        throw new ApiHttpException(
            413,
            'vCard payload exceeds the maximum allowed size of '.self::MAX_VCARD_BYTES.' bytes.',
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

    private function assertVCardPropertyCount(VCard $document, string $domain, string $logLevel): void
    {
        $count = iterator_count($document->children());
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
