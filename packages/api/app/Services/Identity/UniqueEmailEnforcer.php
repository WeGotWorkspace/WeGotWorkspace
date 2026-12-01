<?php

declare(strict_types=1);

namespace App\Services\Identity;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Makes `principals.email` unique (#2508). Normalizes every row, resolves duplicate
 * addresses by role, then adds the unique index.
 *
 * Reads tables only, never models, so it runs on any schema this release can meet:
 * `principals.email`, `users.is_admin`, `team_admins.username`, joined through
 * `principals.uri = principals/<username>`.
 *
 * An upgrade must never halt on data an admin would have to fix, so nothing here
 * throws: a failed index is logged and left off, and the next run retries it.
 */
class UniqueEmailEnforcer
{
    public const INDEX = 'uniq_principals_email';

    private const URI_PREFIX = 'principals/';

    public function hasIndex(): bool
    {
        return Schema::connection('wgw')->hasIndex('principals', self::INDEX);
    }

    /**
     * @return array{cleared: list<array{username: string, email: string}>, indexed: bool}
     */
    public function enforce(): array
    {
        $cleared = [];

        try {
            if (! Schema::connection('wgw')->hasTable('principals') || $this->hasIndex()) {
                return ['cleared' => [], 'indexed' => $this->hasIndex()];
            }

            $this->normalizeRows();
            $cleared = $this->resolveDuplicates();
        } catch (\Throwable $e) {
            Log::warning('Could not resolve duplicate emails: '.$e->getMessage());

            return ['cleared' => $cleared, 'indexed' => false];
        }

        try {
            $this->createIndex();
        } catch (\Throwable $e) {
            Log::warning('Could not add the unique index '.self::INDEX.' on principals.email; sign-in by email stays refused for ambiguous addresses until it is added: '.$e->getMessage());

            return ['cleared' => $cleared, 'indexed' => false];
        }

        return ['cleared' => $cleared, 'indexed' => true];
    }

    protected function createIndex(): void
    {
        Schema::connection('wgw')->table('principals', function ($table): void {
            $table->unique('email', self::INDEX);
        });
    }

    private function normalizeRows(): void
    {
        $db = DB::connection('wgw');
        $rows = $db->table('principals')->whereNotNull('email')->select(['id', 'email'])->orderBy('id')->get();
        foreach ($rows as $row) {
            $normalized = EmailAddress::normalize($row->email);
            if ($normalized !== $row->email) {
                $db->table('principals')->where('id', $row->id)->update(['email' => $normalized]);
            }
        }
    }

    /**
     * @return list<array{username: string, email: string}>
     */
    private function resolveDuplicates(): array
    {
        $db = DB::connection('wgw');
        $duplicated = $db->table('principals')
            ->whereNotNull('email')
            ->groupBy('email')
            ->havingRaw('count(*) > 1')
            ->pluck('email');

        $teamAdmins = Schema::connection('wgw')->hasTable('team_admins')
            ? array_flip($db->table('team_admins')->pluck('username')->all())
            : [];
        $hasAdminColumn = Schema::connection('wgw')->hasColumn('users', 'is_admin');

        $cleared = [];
        foreach ($duplicated as $email) {
            $email = (string) $email;
            $holders = [];
            foreach ($db->table('principals')->where('email', $email)->orderBy('id')->get(['id', 'uri']) as $principal) {
                $username = $this->usernameOf((string) $principal->uri);
                $user = $username === null ? null : $db->table('users')->where('username', $username)->first();
                $role = 0;
                if ($user !== null && $hasAdminColumn && (bool) ($user->is_admin ?? false)) {
                    $role = 2;
                } elseif ($username !== null && isset($teamAdmins[$username])) {
                    $role = 1;
                }
                $holders[] = [
                    'principalId' => (int) $principal->id,
                    'label' => $username ?? (string) $principal->uri,
                    'role' => $role,
                    'userId' => $user !== null ? (int) $user->id : PHP_INT_MAX,
                ];
            }

            // Highest role keeps the address; equal roles go to the lowest users.id.
            usort($holders, static fn (array $a, array $b): int => [$b['role'], $a['userId'], $a['principalId']]
                <=> [$a['role'], $b['userId'], $b['principalId']]);
            array_shift($holders);

            foreach ($holders as $loser) {
                $db->table('principals')->where('id', $loser['principalId'])->update(['email' => null]);
                $cleared[] = ['username' => $loser['label'], 'email' => $email];
                Log::warning('Cleared the duplicate email '.$email.' of user '.$loser['label'].' (#2508): another account with a higher role or lower id keeps it.');
            }
        }

        return $cleared;
    }

    /** `principals/<username>` only; calendar proxies and groups have more segments. */
    private function usernameOf(string $uri): ?string
    {
        if (! str_starts_with($uri, self::URI_PREFIX)) {
            return null;
        }
        $rest = substr($uri, strlen(self::URI_PREFIX));

        return $rest !== '' && ! str_contains($rest, '/') ? $rest : null;
    }
}
