<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Drive\DriveShareService;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\FileShares\FileShareState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * FileShare/byPrincipal (#3223): the caller's grants to one person, Team or email address,
 * optionally inside one folder, replacing `GET /files/shares/by-principal`. Arguments:
 * `principal` (required) and `scope` (a path the caller owns). Answers `principal`,
 * `queriedPrincipalType`, `list` (the entries) and the FileShare `state`.
 *
 * Invited guests are refused (`forbidden`), as `wgw.not-external` refused the route; a
 * `scope` the caller does not own is `forbidden`, a missing `principal` `invalidArguments`.
 */
final class FileShareByPrincipalMethod implements JmapMethodInterface
{
    public function __construct(
        private readonly DriveShareService $shares,
        private readonly ExternalUserGate $external,
        private readonly FileShareState $state,
    ) {}

    public static function name(): string
    {
        return 'FileShare/byPrincipal';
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
        $principal = $args['principal'] ?? null;
        if (! is_string($principal) || trim($principal) === '') {
            throw new JmapMethodException('invalidArguments', 'principal is required.');
        }
        $scope = $args['scope'] ?? null;
        if ($scope !== null && ! is_string($scope)) {
            throw new JmapMethodException('invalidArguments', 'scope must be null or a path.');
        }
        $scopePath = is_string($scope) && trim($scope) !== '' ? $scope : null;

        $snapshot = $this->state->current($username);
        $found = $this->shares->byPrincipal($username, $principal, $scopePath);
        $this->state->remember($username, $snapshot);

        return [
            'accountId' => $username,
            'state' => $snapshot->state,
            'principal' => $found['principal'],
            'queriedPrincipalType' => $found['queriedPrincipalType'],
            'list' => $found['entries'],
        ];
    }
}
