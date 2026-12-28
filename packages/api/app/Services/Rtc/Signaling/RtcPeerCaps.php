<?php

declare(strict_types=1);

namespace App\Services\Rtc\Signaling;

/**
 * Wire capabilities a peer advertises at join (contract C8). This release only
 * stores and mirrors them on rosters; the features behind each flag land in
 * later work. Unknown values are dropped so the column cannot be used as a
 * free-text side channel.
 */
final class RtcPeerCaps
{
    /** The peer acks delivered rows with `since`, so its mailbox survives a lost poll response. */
    public const SINCE_ACK = 'since_ack';

    /**
     * Canonical names. The kebab-case names from before #3144 are read as
     * these ({@see RtcSignalNames}).
     *
     * @var list<string>
     */
    public const KNOWN = ['bin', 'ice_batch', 'ticket', 'meet_dc', 'yjs_http', 'relay_jit', self::SINCE_ACK];

    private const MAX_LENGTH = 190;

    /** Comma-separated for the peer row. */
    public static function encode(mixed $value): string
    {
        if (! is_array($value)) {
            return '';
        }

        $caps = [];
        foreach ($value as $cap) {
            $cap = is_string($cap) ? RtcSignalNames::canonical($cap) : null;
            if ($cap !== null && in_array($cap, self::KNOWN, true) && ! in_array($cap, $caps, true)) {
                $caps[] = $cap;
            }
        }

        return mb_substr(implode(',', $caps), 0, self::MAX_LENGTH);
    }

    /**
     * @return list<string>
     */
    public static function decode(mixed $stored): array
    {
        if (! is_string($stored) || trim($stored) === '') {
            return [];
        }

        return array_values(array_unique(array_filter(
            array_map(static fn (string $cap): string => RtcSignalNames::canonical(trim($cap)), explode(',', $stored)),
            static fn (string $cap): bool => in_array($cap, self::KNOWN, true),
        )));
    }

    /**
     * Caps as the roster shows them: a renamed cap under both names, so a peer
     * on either build finds it.
     *
     * @return list<string>
     */
    public static function forRoster(mixed $stored): array
    {
        $caps = [];
        foreach (self::decode($stored) as $cap) {
            array_push($caps, ...RtcSignalNames::aliases($cap));
        }

        return $caps;
    }

    public static function has(mixed $stored, string $cap): bool
    {
        return in_array(RtcSignalNames::canonical($cap), self::decode($stored), true);
    }
}
