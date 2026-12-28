<?php

declare(strict_types=1);

namespace App\Services\Rtc\Signaling;

/**
 * Signal names that moved from kebab-case to snake_case (#3144). A call can
 * hold browsers on two app versions, so for one full release the server reads
 * both names and speaks the old one, which every client in the field reads.
 * The removal release (#3146) makes {@see wire()} return the new name and
 * drops the old ones.
 */
final class RtcSignalNames
{
    /** Old name => new name. */
    public const RENAMED = [
        'ice-batch' => 'ice_batch',
        'meet-dc' => 'meet_dc',
        'relay-jit' => 'relay_jit',
        'since-ack' => 'since_ack',
        'yjs-http' => 'yjs_http',
        'relay-hint' => 'relay_hint',
        'yjs-sv' => 'yjs_sv',
        'udp-blocked' => 'udp_blocked',
    ];

    /** The name the server stores and compares. */
    public static function canonical(string $name): string
    {
        return self::RENAMED[$name] ?? $name;
    }

    /** The name the server sends: the old one while clients from before #3144 are in the field. */
    public static function wire(string $name): string
    {
        return self::old($name) ?? $name;
    }

    /**
     * Every name a reader may look for: the canonical one first.
     *
     * @return list<string>
     */
    public static function aliases(string $name): array
    {
        $canonical = self::canonical($name);
        $old = self::old($name);

        return $old === null ? [$canonical] : [$canonical, $old];
    }

    /** The kebab-case name of a renamed signal; null for one that never had another name. */
    private static function old(string $name): ?string
    {
        $old = array_search(self::canonical($name), self::RENAMED, true);

        return $old === false ? null : $old;
    }
}
