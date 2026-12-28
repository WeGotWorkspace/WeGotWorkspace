<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Drive\DriveSharePrincipalDirectoryService;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * FileShare/searchPrincipals (#3223): the share picker, replacing
 * `GET /files/shares/principals`. Argument `query` (default empty: the caller's own Teams
 * only). Answers `list`: people who share a Team with the caller and the caller's Teams,
 * at most 20, as before ({@see DriveSharePrincipalDirectoryService}). Invited guests are
 * refused (`forbidden`), as `wgw.not-external` refused the route.
 */
final class FileShareSearchPrincipalsMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly DriveSharePrincipalDirectoryService $directory,
        private readonly ExternalUserGate $external,
    ) {}

    public static function name(): string
    {
        return 'FileShare/searchPrincipals';
    }

    public static function capability(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->external->assertNotExternal($username);
        $query = $args['query'] ?? '';
        if (! is_string($query)) {
            throw new JmapMethodException('invalidArguments', 'query must be a string.');
        }

        return [
            'accountId' => $username,
            'list' => $this->directory->search($username, $query),
        ];
    }
}
