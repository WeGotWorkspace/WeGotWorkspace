<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Versions\FileVersionJmap;

/**
 * FileVersion/changes (#3225). The state is a hash over the caller's roots
 * and their version markers, not a log: an unchanged state answers no
 * changes, a moved one `cannotCalculateChanges` (RFC 8620 §5.2), and the
 * client runs FileVersion/query again for the file it shows. History is
 * read one file and one page at a time, so a per-account delta of every
 * version write would cost a change log for no reader.
 */
final class FileVersionChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly FileVersionJmap $versions) {}

    public static function name(): string
    {
        return 'FileVersion/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::VERSIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $sinceState = $this->sinceState($args);
        $current = $this->versions->state($username);
        if (! hash_equals($current, $sinceState)) {
            throw new JmapMethodException('cannotCalculateChanges', 'Run FileVersion/query again.');
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => $current,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => [],
            'destroyed' => [],
        ];
    }
}
