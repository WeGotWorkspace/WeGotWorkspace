<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration;

use App\Models\GoogleMigrationJob;
use App\Models\GoogleMigrationRun;
use App\Models\Principal;
use App\Models\User;
use App\Services\Admin\AdminConstants;
use App\Services\Admin\AdminGroupManagementService;
use App\Services\Admin\AdminRoleWriter;
use App\Services\Admin\AdminUserProvisionerService;
use App\Services\Drive\DriveShareService;
use App\Services\GoogleMigration\Client\GoogleAuthException;
use App\Services\GoogleMigration\Client\GoogleScopes;
use App\Services\GoogleMigration\Movers\CalendarMover;
use App\Services\GoogleMigration\Movers\ContactsMover;
use App\Services\GoogleMigration\Movers\DriveMover;
use App\Services\GoogleMigration\Movers\GoogleMover;
use App\Services\GoogleMigration\Movers\KeepMover;
use App\Services\GoogleMigration\Movers\MoveStep;
use App\Services\GoogleMigration\Movers\SharedDriveProjects;
use App\Services\GoogleMigration\Movers\TasksMover;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;
use App\Services\GoogleMigration\Wgw\WgwDriveWriter;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;

/**
 * Move a whole Google Workspace organization (Epic #2930).
 *
 * The admin connects, reviews the proposed people and shared drives, and starts a run. A run
 * is a list of jobs (person × data type, or one shared drive) that advance in bounded steps:
 * the admin's open tab calls `step` (shared hosting), or `wgw:google-migration:run` drives it
 * on an install with a worker (decision H). A second run on switch-over day reuses the item
 * fingerprints and only brings what changed.
 */
final class GoogleMigrationService
{
    public const TYPES = ['calendar', 'contacts', 'tasks', 'keep', 'drive'];

    public function __construct(
        private readonly GoogleConnection $connection,
        private readonly AdminUserProvisionerService $users,
        private readonly AdminRoleWriter $roles,
        private readonly AdminGroupManagementService $teams,
        private readonly GroupDirectoryService $groups,
        private readonly TeamRoles $teamRoles,
        private readonly WgwCollectionWriter $collections,
        private readonly WgwDriveWriter $drive,
        private readonly DriveShareService $shares,
        private readonly SharedDriveProjects $projects,
    ) {}

    /**
     * Try a token for each data type as the Google admin. Names the missing scope when the
     * delegation entry lacks it.
     *
     * @return array{ok: bool, types: list<array{type: string, ok: bool, scope: string, readonly: bool, error: string}>, delegationScopes: list<string>}
     */
    public function testAccess(): array
    {
        $http = $this->connection->reader()->http();
        $admin = $this->connection->adminEmail();
        $types = [];
        foreach (GoogleScopes::types() as $type) {
            try {
                $set = $http->scopesFor($admin, $type);
                $types[] = ['type' => $type, 'ok' => true, 'scope' => implode(' ', $set), 'readonly' => $set === GoogleScopes::candidates($type)[0], 'error' => ''];
            } catch (GoogleAuthException $e) {
                $types[] = [
                    'type' => $type,
                    'ok' => false,
                    'scope' => implode(' ', GoogleScopes::candidates($type)[0]),
                    'readonly' => true,
                    'error' => $e->errorCode === 'unauthorized_client'
                        ? 'This scope is not in the delegation entry for client '.$http->clientId().'.'
                        : $e->getMessage(),
                ];
            }
        }

        return [
            'ok' => ! in_array(false, array_column($types, 'ok'), true),
            'types' => $types,
            'delegationScopes' => GoogleScopes::readonlyList(),
        ];
    }

    /**
     * Google people with a proposed account each, the shared drives with their members, and
     * Google Groups as Team suggestions.
     *
     * @return array<string, mixed>
     */
    public function inventory(): array
    {
        $reader = $this->connection->reader();
        $admin = $this->connection->adminEmail();
        $people = [];
        $totalDrive = 0;
        foreach ($reader->users($admin) as $u) {
            $match = $this->matchAccount($u['email']);
            $driveBytes = 0;
            if (! $u['suspended']) {
                try {
                    $driveBytes = $reader->driveUsage($u['email'])['usage'];
                } catch (\Throwable) {
                    // Unknown: never let it slip under the tab cap.
                    $driveBytes = -1;
                }
            }
            $totalDrive += max(0, $driveBytes);
            $people[] = $u + $match + ['driveBytes' => $driveBytes, 'selected' => ! $u['suspended'], 'makeAdmin' => $u['isAdmin']];
        }
        $drives = [];
        foreach ($reader->sharedDrives($admin) as $d) {
            $members = [];
            foreach ($reader->permissions($admin, $d['id'], domainAdmin: true) as $p) {
                if ($p['type'] === 'user') {
                    $members[] = ['email' => $p['email'], 'role' => $p['role']];
                }
            }
            $drives[] = $d + ['team' => $this->driveSlug((string) $d['id'], $d['name']), 'members' => $members, 'projects' => false, 'selected' => true];
        }
        $groups = [];
        try {
            $groups = $reader->groups($admin);
        } catch (\Throwable) {
            // Group read is optional: suggestions only.
        }

        return [
            'people' => $people,
            'sharedDrives' => $drives,
            'groupSuggestions' => $groups,
            'driveBytes' => $totalDrive,
            'tabDriveLimitBytes' => self::tabDriveLimit(),
        ];
    }

    /**
     * Start a run. Creates the accounts and Teams the admin confirmed, then one job per
     * person and data type, and one per shared drive.
     *
     * @param  array<string, mixed>  $options
     */
    public function start(string $adminUsername, array $options): GoogleMigrationRun
    {
        if (GoogleMigrationRun::query()->where('status', 'running')->exists()) {
            throw new \InvalidArgumentException('A move is already running. Finish or cancel it first.');
        }
        $types = array_values(array_intersect(self::TYPES, (array) ($options['types'] ?? self::TYPES)));
        $driver = ($options['driver'] ?? 'tab') === 'worker' ? 'worker' : 'tab';
        $people = [];
        foreach ((array) ($options['people'] ?? []) as $p) {
            if (! is_array($p) || ! ($p['selected'] ?? true) || ! is_string($p['email'] ?? null) || ! is_string($p['username'] ?? null)) {
                continue;
            }
            $people[strtolower($p['email'])] = $p;
        }
        if ($people === []) {
            throw new \InvalidArgumentException('Choose at least one person.');
        }
        if ($driver === 'tab' && in_array('drive', $types, true)) {
            $sizes = array_map(static fn (array $p): int => (int) ($p['driveBytes'] ?? -1), $people);
            if (min($sizes) < 0 || array_sum($sizes) > self::tabDriveLimit()) {
                throw new \InvalidArgumentException('Drive is too large to move from an open tab here. Leave Drive out, or move on an install with a worker.');
            }
        }

        $drives = $this->selectedDrives((array) ($options['sharedDrives'] ?? []));
        $accounts = $this->ensureAccounts($people);
        $previous = GoogleMigrationRun::query()->orderByDesc('id')->first();
        $run = GoogleMigrationRun::query()->create([
            'status' => 'running',
            'pass' => $previous === null ? 1 : $previous->pass + 1,
            'started_by' => $adminUsername,
            'options' => ['types' => $types, 'driver' => $driver, 'people' => array_values($people), 'sharedDrives' => array_values((array) ($options['sharedDrives'] ?? []))],
            'started_at' => now(),
        ]);
        foreach ($accounts as $email => $username) {
            foreach ($types as $type) {
                $cursor = $type === 'drive' ? ['people' => $accounts] : null;
                $this->job($run, $email, $username, $type, '', $cursor);
            }
        }
        foreach ($drives as $selected) {
            $this->startSharedDrive($run, $adminUsername, $selected['drive'], $selected['slug'], $accounts);
        }

        return $run;
    }

    /**
     * Advance the run for at most `$seconds`. Several small jobs can finish in one step.
     *
     * @return array<string, mixed>
     */
    public function step(GoogleMigrationRun $run, float $seconds): array
    {
        // The TTL covers the longest single operation (a Drive download may take 600 s).
        $lock = Cache::lock('google-migration-step:'.$run->id, max((int) ceil($seconds), 600) + 120);
        if (! $lock->get()) {
            // Another request is already working this run.
            return $this->progress($run->refresh()) + ['busy' => true];
        }

        try {
            $deadline = microtime(true) + $seconds;
            // Every step runs at least one job slice, so a tiny budget still makes progress.
            $first = true;
            while ($run->refresh()->status === 'running' && ($first || microtime(true) < $deadline)) {
                $first = false;
                $job = $run->jobs()->whereIn('status', ['running', 'pending'])->orderByRaw("case when status = 'running' then 0 else 1 end")->orderBy('id')->first();
                if ($job === null) {
                    GoogleMigrationRun::query()->whereKey($run->id)->where('status', 'running')->update(['status' => 'done', 'finished_at' => now()]);
                    break;
                }
                $this->runJob($job, $deadline);
            }
        } finally {
            $lock->release();
        }

        return $this->progress($run->refresh());
    }

    public function cancel(GoogleMigrationRun $run): void
    {
        if ($run->status === 'running') {
            $run->update(['status' => 'cancelled', 'finished_at' => now()]);
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function progress(GoogleMigrationRun $run): array
    {
        $jobs = $run->jobs()->orderBy('id')->get();
        $people = [];
        $losses = 0;
        foreach ($jobs as $job) {
            $key = $job->type === 'shared_drive' ? 'team:'.$job->username : $job->google_email;
            $people[$key] ??= [
                'google' => $job->type === 'shared_drive' ? (string) ($job->cursor['name'] ?? $job->target) : $job->google_email,
                'username' => $job->username,
                'kind' => $job->type === 'shared_drive' ? 'team' : 'person',
                'jobs' => [],
            ];
            $people[$key]['jobs'][] = [
                'type' => $job->type,
                'status' => $job->status,
                'counts' => (object) ($job->counts ?? []),
                'losses' => count($job->losses ?? []),
                'error' => $job->error,
                'position' => self::position($job),
            ];
            $losses += count($job->losses ?? []);
        }
        $done = $jobs->whereIn('status', ['done', 'failed'])->count();

        return [
            'id' => $run->id,
            'status' => $run->status,
            'pass' => $run->pass,
            'driver' => (string) ($run->options['driver'] ?? 'tab'),
            'jobsDone' => $done,
            'jobsTotal' => $jobs->count(),
            'losses' => $losses,
            'startedAt' => $run->started_at?->toIso8601String(),
            'finishedAt' => $run->finished_at?->toIso8601String(),
            'people' => array_values($people),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function report(GoogleMigrationRun $run): array
    {
        $rows = [];
        $totals = [];
        foreach ($run->jobs()->orderBy('id')->get() as $job) {
            foreach ($job->counts ?? [] as $k => $n) {
                $totals[$job->type.'.'.$k] = ($totals[$job->type.'.'.$k] ?? 0) + (int) $n;
            }
            foreach ($job->losses ?? [] as $loss) {
                $rows[] = ['who' => $job->type === 'shared_drive' ? 'Team '.$job->username : $job->google_email, 'type' => $job->type] + $loss;
            }
            if ($job->error !== null) {
                $rows[] = ['who' => $job->google_email, 'type' => $job->type, 'item' => '(whole job)', 'reason' => $job->error];
            }
        }
        ksort($totals);

        return ['id' => $run->id, 'pass' => $run->pass, 'status' => $run->status, 'totals' => (object) $totals, 'losses' => $rows];
    }

    public static function tabDriveLimit(): int
    {
        return (int) config('wgw.google_migration.tab_drive_max_bytes', 5 * 1024 ** 3);
    }

    private function runJob(GoogleMigrationJob $job, float $deadline): void
    {
        $step = new MoveStep($job, $deadline, $this->connection->adminEmail());
        $job->status = 'running';
        try {
            $done = $this->mover($job->type)->step($step);
            $job->status = $done ? 'done' : 'running';
        } catch (\Throwable $e) {
            $job->status = 'failed';
            $job->error = mb_substr($e->getMessage(), 0, 1000);
        }
        $job->cursor = $step->cursor;
        $job->counts = $step->counts;
        $job->losses = $step->losses;
        $job->save();
    }

    private function mover(string $type): GoogleMover
    {
        $reader = $this->connection->reader();

        return match ($type) {
            'calendar' => new CalendarMover($reader, $this->collections),
            'tasks' => new TasksMover($reader, $this->collections),
            'keep' => new KeepMover($reader, $this->collections),
            'contacts' => new ContactsMover($reader, $this->collections),
            'drive', 'shared_drive' => new DriveMover($reader, $this->drive, $this->collections, $this->shares, $this->projects),
            default => throw new \InvalidArgumentException("Unknown job type {$type}."),
        };
    }

    /**
     * @param  array<string, array<string, mixed>>  $people
     * @return array<string, string> google email => username
     */
    private function ensureAccounts(array $people): array
    {
        // Check every username before anything is created: unique in the request, and if taken, this person's own account.
        $seen = [];
        foreach ($people as $email => $p) {
            $username = strtolower(trim((string) $p['username']));
            if (isset($seen[$username])) {
                throw new \InvalidArgumentException("The username {$username} is used for more than one person. Choose another.");
            }
            $seen[$username] = true;
            if (User::query()->where('username', $username)->exists()) {
                $own = Principal::query()->where('uri', 'principals/'.$username)->value('email');
                if (! is_string($own) || strtolower($own) !== strtolower($email)) {
                    throw new \InvalidArgumentException("The username {$username} belongs to another account. Choose another.");
                }
            }
        }
        $accounts = [];
        foreach ($people as $email => $p) {
            $username = strtolower(trim((string) $p['username']));
            $exists = User::query()->where('username', $username)->exists();
            if (! $exists) {
                $this->users->create(
                    $username,
                    Str::password(32),
                    (string) ($p['name'] ?? $username),
                    $email,
                    [],
                    (bool) ($p['makeAdmin'] ?? false),
                );
            } elseif ((bool) ($p['makeAdmin'] ?? false) && ! (bool) User::query()->where('username', $username)->value('is_admin')) {
                $this->roles->set($username, true, 'google-migration');
            }
            $accounts[$email] = $username;
        }

        return $accounts;
    }

    /**
     * Validate every selected shared drive's Team slug before anything is created: no two drives
     * share one, and an existing Team is reused only by the drive an earlier run mapped to it.
     *
     * @param  array<mixed>  $drives
     * @return list<array{drive: array<string, mixed>, slug: string}>
     */
    private function selectedDrives(array $drives): array
    {
        $selected = [];
        $seen = [];
        foreach ($drives as $d) {
            if (! is_array($d) || ! ($d['selected'] ?? true) || ! is_string($d['id'] ?? null)) {
                continue;
            }
            $slug = $this->driveSlug($d['id'], (string) ($d['team'] ?? $d['name'] ?? ''));
            if (isset($seen[$slug])) {
                throw new \InvalidArgumentException("More than one shared drive would become the Team {$slug}. Rename one.");
            }
            $seen[$slug] = true;
            $taken = Principal::query()->where('uri', AdminConstants::GROUP_PREFIX.$slug)->exists();
            if ($taken && ! GoogleMigrationJob::query()->where('type', 'shared_drive')->where('target', $d['id'])->where('username', $slug)->exists()) {
                throw new \InvalidArgumentException("The Team {$slug} already exists and is not this shared drive. Rename the Team.");
            }
            $selected[] = ['drive' => $d, 'slug' => $slug];
        }

        return $selected;
    }

    /** A valid Team slug for a shared drive: a too-short or empty name gets a stable suffix from the drive id. */
    private function driveSlug(string $driveId, string $name): string
    {
        $clean = trim((string) preg_replace('/[^a-z0-9_-]+/', '-', strtolower(Str::ascii($name))), '-_');
        $clean = substr($clean, 0, 56);
        if (preg_match('/^[a-z0-9][a-z0-9_-]{1,62}$/', $clean) !== 1) {
            $clean = ($clean === '' ? 'team' : $clean).'-'.substr(hash('sha256', $driveId), 0, 6);
        }

        return $clean;
    }

    /**
     * @param  array<string, mixed>  $drive
     * @param  array<string, string>  $accounts
     */
    private function startSharedDrive(GoogleMigrationRun $run, string $adminUsername, array $drive, string $slug, array $accounts): void
    {
        $name = (string) ($drive['name'] ?? $slug);
        $members = [];
        $organizers = [];
        $reader = '';
        foreach ((array) ($drive['members'] ?? []) as $m) {
            $username = $accounts[strtolower((string) ($m['email'] ?? ''))] ?? null;
            if ($username === null) {
                continue;
            }
            $members[] = $username;
            if (($m['role'] ?? '') === 'organizer') {
                $organizers[] = $username;
            }
            // Read the drive as one of its people, an organizer when there is one.
            if ($reader === '' || (($m['role'] ?? '') === 'organizer' && $organizers === [$username])) {
                $reader = (string) $m['email'];
            }
        }
        $groupUri = AdminConstants::GROUP_PREFIX.$slug;
        if (! Principal::query()->where('uri', $groupUri)->exists()) {
            $this->teams->create($slug, $name);
        }
        $existing = $this->groups->memberPrincipalUris($groupUri);
        $all = array_values(array_unique(array_merge(
            array_map(static fn (string $uri): string => substr($uri, strlen('principals/')), $existing),
            $members,
        )));
        $this->groups->replaceMembers($groupUri, $all);
        foreach ($organizers as $username) {
            $this->teamRoles->appoint($slug, $username);
        }
        // Only people who were actually added: a reader who was not moved gained nothing.
        $widened = array_values(array_filter((array) ($drive['members'] ?? []), static fn (mixed $m): bool => is_array($m)
            && in_array($m['role'] ?? '', ['reader', 'commenter'], true)
            && isset($accounts[strtolower((string) ($m['email'] ?? ''))])));
        $job = $this->job($run, $reader !== '' ? $reader : $this->connection->adminEmail(), $slug, 'shared_drive', (string) $drive['id'], [
            'name' => $name,
            'projects' => (bool) ($drive['projects'] ?? false),
            'actor' => $organizers[0] ?? ($members[0] ?? $adminUsername),
        ]);
        if ($widened !== []) {
            $job->losses = array_map(static fn (array $m): array => [
                'item' => (string) $m['email'],
                'reason' => "Was {$m['role']} on \"{$name}\"; as a Team member they can now edit.",
            ], $widened);
            $job->save();
        }
    }

    /**
     * @param  array<string, mixed>|null  $cursor
     */
    private function job(GoogleMigrationRun $run, string $email, string $username, string $type, string $target, ?array $cursor): GoogleMigrationJob
    {
        return GoogleMigrationJob::query()->create([
            'run_id' => $run->id,
            'google_email' => $email,
            'username' => $username,
            'type' => $type,
            'target' => $target,
            'status' => 'pending',
            'cursor' => $cursor,
        ]);
    }

    /**
     * @return array{username: string, account: string, collision: string}
     */
    private function matchAccount(string $email): array
    {
        $byEmail = Principal::query()->where('email', $email)->where('uri', 'like', 'principals/%')->where('uri', 'not like', AdminConstants::GROUP_PREFIX.'%')->value('uri');
        if (is_string($byEmail)) {
            return ['username' => substr($byEmail, strlen('principals/')), 'account' => 'existing', 'collision' => ''];
        }
        $username = self::usernameFor($email);
        if (User::query()->where('username', $username)->exists()) {
            return ['username' => $username, 'account' => 'new', 'collision' => 'The username '.$username.' belongs to another account. Choose another.'];
        }

        return ['username' => $username, 'account' => 'new', 'collision' => ''];
    }

    public static function usernameFor(string $email): string
    {
        $local = strtolower((string) strstr($email, '@', true));
        $name = trim((string) preg_replace('/[^a-z0-9_-]+/', '-', Str::ascii($local)), '-_');

        return substr($name === '' ? 'user' : $name, 0, 63);
    }

    private static function position(GoogleMigrationJob $job): string
    {
        $c = $job->cursor ?? [];
        if (isset($c['planned'], $c['fi'])) {
            return $c['fi'].'/'.$c['planned'];
        }
        if (isset($c['calendars'], $c['ci'])) {
            return $c['ci'].'/'.count((array) $c['calendars']).' calendars';
        }

        return '';
    }
}
