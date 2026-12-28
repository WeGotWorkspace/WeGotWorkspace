<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * The NAMESPACE reply (RFC 2342): personal, other users' and shared
 * namespaces. Mail creates folders under the first personal one.
 */
final readonly class ImapNamespaces
{
    /** Most namespaces kept per kind. */
    private const MAX_PER_KIND = 16;

    /**
     * @param  list<ImapNamespace>  $personal
     * @param  list<ImapNamespace>  $otherUsers
     * @param  list<ImapNamespace>  $shared
     */
    public function __construct(
        public array $personal,
        public array $otherUsers = [],
        public array $shared = [],
    ) {}

    /** The first personal namespace; a root one with $delimiter when the server listed none. */
    public function personal(?string $delimiter = null): ImapNamespace
    {
        return $this->personal[0] ?? new ImapNamespace('', $delimiter);
    }

    /** From the arguments after `* NAMESPACE `; null when they do not parse. */
    public static function parse(string $arguments): ?self
    {
        $values = ImapResponseParser::parse($arguments);
        if (count($values) < 3) {
            return null;
        }
        $kinds = [];
        foreach (array_slice($values, 0, 3) as $kind) {
            if ($kind === null) {
                $kinds[] = [];

                continue;
            }
            if (! is_array($kind)) {
                return null;
            }
            $list = [];
            foreach (array_slice($kind, 0, self::MAX_PER_KIND) as $entry) {
                if (! is_array($entry) || ! is_string($entry[0] ?? null)) {
                    return null;
                }
                $prefix = ImapMailboxName::decode($entry[0]);
                $delimiter = $entry[1] ?? null;
                if ($prefix === null || (! is_string($delimiter) && $delimiter !== null) || (is_string($delimiter) && strlen($delimiter) !== 1)) {
                    return null;
                }
                $list[] = new ImapNamespace($prefix, $delimiter);
            }
            $kinds[] = $list;
        }

        return new self($kinds[0], $kinds[1], $kinds[2]);
    }
}
