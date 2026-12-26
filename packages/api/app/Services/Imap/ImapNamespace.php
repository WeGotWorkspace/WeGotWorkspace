<?php

declare(strict_types=1);

namespace App\Services\Imap;

/**
 * One namespace from NAMESPACE (RFC 2342): a prefix such as `INBOX.` or
 * `` and its hierarchy delimiter (null for a flat namespace).
 */
final readonly class ImapNamespace
{
    public function __construct(
        public string $prefix,
        public ?string $delimiter,
    ) {}

    /**
     * The full name for a folder path under this namespace: on a Cyrus host
     * with `INBOX.` and `.`, `['Projects', 'Q1']` gives `INBOX.Projects.Q1`.
     *
     * @param  list<string>  $segments
     */
    public function fullName(array $segments): string
    {
        if ($segments === [] || ($this->delimiter === null && count($segments) > 1)) {
            throw new ImapException(ImapException::PROTOCOL_ERROR, 'This folder path cannot be made in the mailbox.');
        }
        foreach ($segments as $segment) {
            if ($segment === '' || ($this->delimiter !== null && str_contains($segment, $this->delimiter))) {
                throw new ImapException(ImapException::PROTOCOL_ERROR, 'A folder name may not contain the hierarchy delimiter.');
            }
        }

        return $this->prefix.implode((string) $this->delimiter, $segments);
    }

    /**
     * Path segments of a listed name under this namespace, for display:
     * `INBOX.Projects.Q1` gives `['Projects', 'Q1']`. `INBOX` itself and
     * names outside the prefix keep their full name split by the delimiter.
     *
     * @return list<string>
     */
    public function segments(string $fullName): array
    {
        $local = $this->prefix !== '' && strcasecmp($fullName, 'INBOX') !== 0 && str_starts_with($fullName, $this->prefix)
            ? substr($fullName, strlen($this->prefix))
            : $fullName;
        if ($local === '') {
            return [$fullName];
        }

        return $this->delimiter === null || $this->delimiter === '' ? [$local] : explode($this->delimiter, $local);
    }
}
