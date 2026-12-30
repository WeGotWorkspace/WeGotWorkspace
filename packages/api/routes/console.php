<?php

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Models\MailAccount;
use App\Models\SecurityPolicyChange;
use App\Models\User;
use App\Services\Auth\Mfa\AuthChallengeService;
use App\Services\Auth\Mfa\UserMfaService;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\Policy\SecurityPolicyWriter;
use App\Services\Calendars\Availability\AvailabilityCachePruner;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Calendars\DefaultCalendarColorMigrator;
use App\Services\Calendars\Imip\ImipMailboxPoller;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Collab\Log\CollabUpdateLog;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Contacts\CardKindIndex;
use App\Services\Contacts\CardTextIndex;
use App\Services\Contacts\GroupMemberUriBackfill;
use App\Services\Identity\UniqueEmailEnforcer;
use App\Services\Installer\DevCalendarEventCatalog;
use App\Services\Installer\DevCalendarEventSeeder;
use App\Services\Installer\DevContactCatalog;
use App\Services\Installer\DevContactSeeder;
use App\Services\Installer\DevInstallBootstrap;
use App\Services\Installer\DevNoteCatalog;
use App\Services\Installer\DevNoteSeeder;
use App\Services\Installer\DevSeedGuard;
use App\Services\Installer\DevSeedRunner;
use App\Services\Installer\InstallerJwtKeyGenerator;
use App\Services\Installer\InstallerVapidKeyGenerator;
use App\Services\Installer\ProductionInstallBootstrap;
use App\Services\Installer\WgwConfigMigrator;
use App\Services\Installer\WgwSchemaMigrator;
use App\Services\Jmap\Blobs\JmapBlobMaintenance;
use App\Services\Jmap\FileNodes\FileNodeReindexer;
use App\Services\Jmap\Push\PushTypesDocs;
use App\Services\LinkPreviews\LinkPreviewImageStore;
use App\Services\LinkPreviews\LinkPreviewService;
use App\Services\Mail\Index\MailPreviewRepair;
use App\Services\Mail\Later\MailDueWork;
use App\Services\Mail\Sync\MailFetcher;
use App\Services\Meet\MeetReservationService;
use App\Services\Notes\EventCalendarJournalStripper;
use App\Services\Notes\NotesFileMigrator;
use App\Services\Notify\AlarmChecks;
use App\Services\Notify\AlertDueScheduler;
use App\Services\Notify\NotificationRetention;
use App\Services\Notify\PushFailureTally;
use App\Services\Notify\VapidPushService;
use App\Services\Rtc\RtcHousekeepingService;
use App\Services\Tasks\DefaultMixedCalendarMigrator;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Services\Tasks\TaskQueryIndex;
use App\Support\Cache\ExpiredCacheEntryPruner;
use App\Support\PublicAppUrl;
use Illuminate\Console\Command;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Artisan::command('wgw:schema-migrate', function (WgwSchemaMigrator $migrator): int {
    $before = $migrator->currentVersion();
    $migrator->migrate();
    $after = $migrator->currentVersion();

    if ($after === $before) {
        $this->info("WGW schema already at version {$after}.");

        return Command::SUCCESS;
    }

    $this->info("WGW schema migrated {$before} → {$after}.");

    return Command::SUCCESS;
})->purpose('Apply pending database/migrations/wgw migrations on the wgw connection');

Artisan::command('wgw:email:enforce-unique', function (UniqueEmailEnforcer $enforcer): int {
    $result = $enforcer->enforce();

    foreach ($result['cleared'] as $row) {
        $this->warn("Cleared {$row['email']} of {$row['username']}.");
    }
    if ($result['cleared'] === []) {
        $this->info('No addresses had to be cleared.');
    }
    if ($result['indexed']) {
        $this->info('Emails are unique (uniq_principals_email is in place).');
    } else {
        $this->warn('The unique index could not be added; see the log. Run this command again.');
    }

    return Command::SUCCESS;
})->purpose('Resolve duplicate emails by role and add the unique index on principals.email');

Artisan::command('wgw:ensure-app-key', function (): int {
    // Docker entrypoints run this on every start. Generate APP_KEY only when
    // the key Laravel loaded is empty (first boot from .env.example); never
    // replace a key Laravel loads, or everything Crypt sealed under it is lost
    // (refresh tokens, share links, collab ticket key). config('app.key') is
    // what dotenv actually loaded, so duplicate lines, CRLF and quotes need no
    // parsing here. Never print the key.
    if ((string) config('app.key') !== '') {
        // Doing nothing is safe wherever the value came from.
        return Command::SUCCESS;
    }

    // The empty check above only holds while config('app.key') comes from the
    // .env just loaded. A cached config (config:cache / optimize) could hold an
    // empty key while .env has a working one, so never write then.
    if ($this->laravel->configurationIsCached()) {
        $this->error('Config is cached; not touching APP_KEY. Run config:clear, or set APP_KEY by hand.');

        return Command::FAILURE;
    }

    // No --force on purpose: key:generate only asks for confirmation when a
    // key is already set, and here it is empty. --force is what replaced the
    // key on every start.
    $this->callSilently('key:generate', ['--no-interaction' => true]);
    // key:generate sets the loaded config when it wrote the key. A separate
    // lookup on purpose: PHPStan would otherwise reuse the first result.
    if ((string) $this->laravel->make('config')->get('app.key') === '') {
        $this->error('Could not write APP_KEY to '.$this->laravel->environmentFilePath().'. Check that it has an APP_KEY= line.');

        return Command::FAILURE;
    }
    $this->info('Generated APP_KEY.');

    return Command::SUCCESS;
})->purpose('Generate APP_KEY when it is empty; never replaces a key Laravel loads');

Artisan::command('wgw:mfa:reset {username}', function (UserMfaService $mfa): int {
    // Lost phone, or APP_KEY changed and the secret no longer decrypts
    // (#2273). Never reads the secret; ends every session of the user.
    $argument = $this->argument('username');
    $username = strtolower(trim(is_string($argument) ? $argument : ''));
    if (! User::query()->where('username', $username)->exists()) {
        $this->error("No user {$username}.");

        return Command::FAILURE;
    }
    $mfa->reset($username);
    $this->info("Two-factor is off for {$username}. They sign in with their password and can set it up again.");

    return Command::SUCCESS;
})->purpose('Turn off two-factor sign-in for one user (lost phone or unreadable secret)');

Artisan::command('wgw:security-policy {--two-factor= : off, admins or everyone} {--protocol= : account_password_allowed, app_passwords_only or off} {--grace-days= : 0 to 90}', function (SecurityPolicy $policy, SecurityPolicyWriter $writer): int {
    // The admin security policy (#3049) from the server, for an admin who
    // cannot reach the web app. Every change is logged with actor `cli`.
    $values = [];
    foreach (['two-factor' => 'twoFactor', 'protocol' => 'protocolSignIn', 'grace-days' => 'graceDays'] as $option => $key) {
        $value = $this->option($option);
        if (is_string($value) && $value !== '') {
            $values[$key] = $value;
        }
    }
    if ($values !== []) {
        try {
            $changed = $writer->save($values, SecurityPolicyChange::ACTOR_CLI);
        } catch (ApiHttpException $e) {
            $this->error($e->getMessage());

            return Command::FAILURE;
        }
        $this->info($changed === [] ? 'Nothing changed.' : 'Changed: '.implode(', ', $changed).'.');
        $policy = app(SecurityPolicy::class);
    }
    $this->line('Two-factor: '.$policy->twoFactor().($policy->twoFactorDeadline() !== null ? ' (no skipping from '.$policy->twoFactorDeadline()->toIso8601String().')' : ''));
    $this->line('Protocol sign-in: '.$policy->protocol().($policy->protocolDeadline() !== null ? ' (account password refused from '.$policy->protocolDeadline()->toIso8601String().')' : ''));
    $this->line('Grace days: '.$policy->graceDays());

    return Command::SUCCESS;
})->purpose('Show or change the admin security policy (required two-factor, DAV sign-in)');

Artisan::command('wgw:jwt-keys', function (InstallerJwtKeyGenerator $jwtKeys): int {
    $jwtKeys->ensureKeys();
    $this->info('JWT signing keys are ready under the install data directory (wgw-content/keys/).');

    return Command::SUCCESS;
})->purpose('Create RSA JWT signing keys for local dev when missing (idempotent)');

Artisan::command('wgw:dev-install', function (DevInstallBootstrap $bootstrap): int {
    $fresh = $bootstrap->ensure();
    if ($fresh) {
        $user = strtolower(trim((string) (getenv('WGW_DEV_USERNAME') ?: 'admin')));
        $this->info("Local dev install ready (admin user: {$user}, teammate: member, default password: storybook-dev).");
    } else {
        $this->info('Local dev install already present — skipped.');
    }

    return Command::SUCCESS;
})->purpose('Bootstrap packages/api/.env WGW_* keys, the database (SQLite unless WGW_INSTALL_DB_* names another), and the admin user for dev/preview (idempotent)');

Artisan::command('wgw:config-migrate', function (WgwConfigMigrator $migrator): int {
    if (! $migrator->migrateIfNeeded()) {
        $this->info('No legacy wgw-config.php found — nothing to migrate.');

        return Command::SUCCESS;
    }

    $this->info('Migrated wgw-config.php to packages/api/.env (backup kept, legacy file removed).');

    return Command::SUCCESS;
})->purpose('One-shot migration from legacy wgw-config.php to WGW_* keys in packages/api/.env');

Artisan::command('wgw:install', function (ProductionInstallBootstrap $bootstrap): int {
    try {
        $result = $bootstrap->run('');
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    return match ($result) {
        'installed' => tap(Command::SUCCESS, fn () => $this->info('Headless install complete.')),
        'skipped' => tap(Command::SUCCESS, fn () => $this->info('Already installed — skipped.')),
        'incomplete' => tap(Command::FAILURE, fn () => $this->comment('Install env incomplete or headless disabled — wizard will run.')),
    };
})->purpose('Production headless install when WGW_INSTALL_HEADLESS=1 and required WGW_INSTALL_* vars are set');

Artisan::command('wgw:contacts:sanitize-group-member-uris', function (GroupMemberUriBackfill $backfill): int {
    $result = $backfill->run();
    $this->info(sprintf(
        'Scanned %d card(s); updated %d with normalized member URIs.',
        $result['scanned'],
        $result['updated'],
    ));

    return Command::SUCCESS;
})->purpose('Repair macOS-corrupt group member URIs in stored contact vCards');

Artisan::command('wgw:tasks:provision-inbox', function (InboxTaskListProvisioner $provisioner): int {
    $result = $provisioner->ensureForAllUsers();
    $this->info(sprintf(
        'Scanned %d user(s); created Inbox for %d; skipped %d (already present).',
        $result['scanned'],
        $result['created'],
        $result['skipped'],
    ));

    return Command::SUCCESS;
})->purpose('Ensure each user has a VTODO-only Inbox task list (idempotent)');

Artisan::command('wgw:tasks:migrate-default-vtodos', function (DefaultMixedCalendarMigrator $migrator): int {
    $result = $migrator->migrateAllUsers();
    $this->info(sprintf(
        'Scanned %d user(s); migrated %d mixed default calendar(s); moved %d VTODO object(s); skipped %d.',
        $result['scanned'],
        $result['migrated'],
        $result['movedObjects'],
        $result['skipped'],
    ));

    return Command::SUCCESS;
})->purpose('Move VTODOs from mixed default calendars into Inbox and strip VTODO from default (idempotent)');

Artisan::command('wgw:calendars:migrate-default-colors', function (DefaultCalendarColorMigrator $migrator): int {
    $result = $migrator->migrateAll();
    $this->info(sprintf(
        'Scanned %d provisioned calendar(s); updated %d; skipped %d.',
        $result['scanned'],
        $result['updated'],
        $result['skipped'],
    ));

    return Command::SUCCESS;
})->purpose('Assign distinct colors to provisioned calendars still on the shared default (idempotent)');

Artisan::command('wgw:calendars:provision-collections', function (UserCalendarCollectionsProvisioner $provisioner): int {
    $users = $provisioner->ensureForAllUsers();
    $groups = $provisioner->ensureForAllGroups();
    $this->info(sprintf(
        'Users: scanned %d, created %d collection(s), skipped %d.',
        $users['scanned'],
        $users['created'],
        $users['skipped'],
    ));
    $this->info(sprintf(
        'Groups: scanned %d, created %d calendar(s), skipped %d.',
        $groups['scanned'],
        $groups['created'],
        $groups['skipped'],
    ));

    return Command::SUCCESS;
})->purpose('Provision home/work VEVENT calendars, VTODO lists, VJOURNAL notebooks, and group collections (idempotent)');

Artisan::command('wgw:jmap-push:docs {--check : Only report drift, write nothing}', function (PushTypesDocs $docs): int {
    $targets = [
        base_path('openapi/openapi.json') => $docs->applyToOpenApi(...),
        base_path('../../docs/architecture/jmap-push.md') => $docs->applyToMarkdown(...),
    ];
    $drift = false;
    foreach ($targets as $path => $apply) {
        if (! is_file($path)) {
            $this->warn('Skipped, not found: '.$path);

            continue;
        }
        $current = (string) file_get_contents($path);
        $next = $apply($current);
        if ($next === $current) {
            continue;
        }
        $drift = true;
        if ($this->option('check')) {
            $this->error($path.' does not match the push source registry. Run: php artisan wgw:jmap-push:docs');
        } else {
            file_put_contents($path, $next);
            $this->info('Wrote '.$path);
        }
    }

    return $drift && $this->option('check') ? Command::FAILURE : Command::SUCCESS;
})->purpose('Write the push type list of the OpenAPI document and the types table of jmap-push.md from the push source registry');

Artisan::command('wgw:contacts:provision-address-books', function (AddressBookProvisioner $provisioner): int {
    $users = $provisioner->ensureForAllUsers();
    $groups = $provisioner->ensureForAllGroups();
    $this->info(sprintf(
        'Users: scanned %d, created %d address book(s), skipped %d.',
        $users['scanned'],
        $users['created'],
        $users['skipped'],
    ));
    $this->info(sprintf(
        'Groups: scanned %d, created %d address book(s), skipped %d.',
        $groups['scanned'],
        $groups['created'],
        $groups['skipped'],
    ));

    return Command::SUCCESS;
})->purpose('Provision one address book per user and group principal (idempotent)');

Artisan::command('wgw:notes:migrate-files {--discard-yjs : Delete .md.yjs collaborative-edit sidecars (kept by default)}', function (NotesFileMigrator $migrator): int {
    $result = $migrator->migrate(discardYjs: (bool) $this->option('discard-yjs'));
    $this->info(sprintf(
        'Mapped %d path(s); imported %d; already imported %d; starred %d; skipped %d; discarded %d yjs; images %d.',
        $result['mapped'],
        $result['imported'],
        $result['alreadyImported'],
        $result['starred'],
        $result['skipped'],
        $result['discardedYjs'],
        $result['images'],
    ));
    foreach ($result['notices'] as $notice) {
        $this->line($notice);
    }

    return Command::SUCCESS;
})->purpose('One-way import of Drive .notes markdown into VJOURNAL notebooks (idempotent; the update runs it too)');

Artisan::command('wgw:notes:strip-event-journals', function (EventCalendarJournalStripper $stripper): int {
    $result = $stripper->stripAll();
    $this->info(sprintf(
        'Scanned %d calendar(s); stripped VJOURNAL from %d; moved %d journal object(s); skipped %d.',
        $result['scanned'],
        $result['stripped'],
        $result['movedObjects'],
        $result['skipped'],
    ));
    $repair = $stripper->repairStranded();
    $this->info(sprintf(
        'Moved %d stranded journal object(s) from %d calendar(s) without VJOURNAL; left %d in place (uid already in the notebook).',
        $repair['movedObjects'],
        $repair['repaired'],
        $repair['collisions'],
    ));

    return Command::SUCCESS;
})->purpose('Strip VJOURNAL from event calendars and move stray journals into notes-general (idempotent)');

Artisan::command('wgw:calendars:seed-dev {--force} {--username=} {--profile=}', function (DevCalendarEventSeeder $seeder): int {
    $rawName = $this->option('username');
    if (! is_string($rawName) || $rawName === '') {
        $fromEnv = getenv('WGW_DEV_USERNAME');
        $rawName = is_string($fromEnv) && $fromEnv !== '' ? $fromEnv : 'admin';
    }
    $username = strtolower(trim($rawName));
    $rawProfile = $this->option('profile');
    $profile = strtolower(trim(is_string($rawProfile) && $rawProfile !== '' ? $rawProfile : DevCalendarEventCatalog::PROFILE_FULL));
    if ($profile === '') {
        $profile = DevCalendarEventCatalog::PROFILE_FULL;
    }

    try {
        $result = $seeder->seed($username, $profile, (bool) $this->option('force'));
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    $this->info(sprintf(
        'Seeded calendar events for %s (%s): created %d, skipped %d, deleted %d [%s].',
        $username,
        $profile,
        $result['created'],
        $result['skipped'],
        $result['deleted'],
        (string) config('database.connections.wgw.database'),
    ));

    return Command::SUCCESS;
})->purpose('Seed hundreds of local-dev calendar events for the admin user (idempotent; --force recreates)');

Artisan::command('wgw:notes:seed-dev {--force} {--username=} {--profile=}', function (DevNoteSeeder $seeder): int {
    $rawName = $this->option('username');
    if (! is_string($rawName) || $rawName === '') {
        $fromEnv = getenv('WGW_DEV_USERNAME');
        $rawName = is_string($fromEnv) && $fromEnv !== '' ? $fromEnv : 'admin';
    }
    $username = strtolower(trim($rawName));
    $rawProfile = $this->option('profile');
    $profile = strtolower(trim(is_string($rawProfile) && $rawProfile !== '' ? $rawProfile : DevNoteCatalog::PROFILE_FULL));
    if ($profile === '') {
        $profile = DevNoteCatalog::PROFILE_FULL;
    }

    try {
        $result = $seeder->seed($username, $profile, (bool) $this->option('force'));
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    $this->info(sprintf(
        'Seeded notes for %s (%s): created %d, skipped %d, deleted %d, starred %d, notebooks+%d [%s].',
        $username,
        $profile,
        $result['created'],
        $result['skipped'],
        $result['deleted'],
        $result['starred'],
        $result['notebooks'],
        (string) config('database.connections.wgw.database'),
    ));

    return Command::SUCCESS;
})->purpose('Seed ~1000 local-dev VJOURNAL notes for the admin user (idempotent; --force recreates)');

Artisan::command('wgw:contacts:seed-dev {--force} {--username=} {--profile=} {--count=}', function (DevContactSeeder $seeder): int {
    $rawName = $this->option('username');
    if (! is_string($rawName) || $rawName === '') {
        $fromEnv = getenv('WGW_DEV_USERNAME');
        $rawName = is_string($fromEnv) && $fromEnv !== '' ? $fromEnv : 'admin';
    }
    $username = strtolower(trim($rawName));
    $rawProfile = $this->option('profile');
    $profile = strtolower(trim(is_string($rawProfile) && $rawProfile !== '' ? $rawProfile : DevContactCatalog::PROFILE_FULL));
    if ($profile === '') {
        $profile = DevContactCatalog::PROFILE_FULL;
    }
    $countOption = $this->option('count');
    $count = null;
    if ($countOption !== null && $countOption !== '') {
        if (! is_string($countOption) || ! ctype_digit($countOption)) {
            $this->error('Contacts seed count must be a positive integer.');

            return Command::FAILURE;
        }
        $count = (int) $countOption;
    }

    try {
        $result = $seeder->seed($username, $profile, (bool) $this->option('force'), $count);
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    $this->info(sprintf(
        'Seeded contacts for %s (%s): created %d, skipped %d, deleted %d [%s].',
        $username,
        $count === null ? $profile : 'count='.$count,
        $result['created'],
        $result['skipped'],
        $result['deleted'],
        (string) config('database.connections.wgw.database'),
    ));

    return Command::SUCCESS;
})->purpose('Seed local-dev vCard contacts for the admin user (idempotent; --force recreates; --profile=large or --count=)');

Artisan::command('wgw:e2e-reset-api-budget {usernames*}', function (DevSeedGuard $guard): int {
    try {
        $guard->assertAllowed('an API budget reset');
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    $used = [];
    foreach ((array) $this->argument('usernames') as $raw) {
        $username = strtolower(trim((string) $raw));
        if ($username !== '') {
            $used[$username] = WgwApiRateLimiters::resetAccountBudget($username);
        }
    }
    $this->line((string) json_encode(['limit' => WgwApiRateLimiters::API_REQUESTS_PER_MINUTE, 'used' => $used]));

    return Command::SUCCESS;
})->purpose('Local e2e only: print and clear the wgw-api request budget of the named accounts (refused outside a local checkout)');

Artisan::command('wgw:e2e-link-preview {username} {url}', function (DevSeedGuard $guard): int {
    try {
        $guard->assertAllowed('a link preview seed');
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    $username = $this->argument('username');
    $username = strtolower(trim(is_string($username) ? $username : ''));
    $url = $this->argument('url');
    $url = trim(is_string($url) ? $url : '');
    $host = (string) parse_url($url, PHP_URL_HOST);
    $preview = [
        'id' => (string) Str::ulid(),
        'url' => $url,
        'title' => 'E2E preview title',
        'description' => 'Seeded without an outside fetch.',
        'siteName' => $host,
    ];
    Cache::put(
        LinkPreviewService::issuedKey($username, $preview['id']),
        $preview,
        LinkPreviewService::ISSUED_TTL_SECONDS,
    );
    $this->line((string) json_encode($preview));

    return Command::SUCCESS;
})->purpose('Local e2e only: issue one link preview to the named account without an outside fetch (refused outside a local checkout)');

Artisan::command('wgw:seed-dev {apps?*} {--force} {--username=} {--profile=}', function (DevSeedRunner $runner): int {
    $rawName = $this->option('username');
    if (! is_string($rawName) || $rawName === '') {
        $fromEnv = getenv('WGW_DEV_USERNAME');
        $rawName = is_string($fromEnv) && $fromEnv !== '' ? $fromEnv : 'admin';
    }
    $username = strtolower(trim($rawName));
    $rawProfile = $this->option('profile');
    $profile = strtolower(trim(is_string($rawProfile) && $rawProfile !== '' ? $rawProfile : 'full'));
    if ($profile === '') {
        $profile = 'full';
    }
    /** @var list<string> $apps */
    $apps = array_values(array_filter(
        array_map(static fn (mixed $app): string => strtolower(trim((string) $app)), (array) $this->argument('apps')),
        static fn (string $app): bool => $app !== '',
    ));

    try {
        $results = $runner->seed($username, $apps === [] ? null : $apps, $profile, (bool) $this->option('force'));
    } catch (RuntimeException $e) {
        $this->error($e->getMessage());

        return Command::FAILURE;
    }

    foreach ($results as $result) {
        $extra = '';
        if (isset($result['extra'])) {
            foreach ($result['extra'] as $key => $value) {
                $extra .= sprintf(', %s %d', $key, $value);
            }
        }
        $this->info(sprintf(
            'Seeded %s for %s (%s): created %d, skipped %d, deleted %d%s.',
            $result['app'],
            $username,
            $profile,
            $result['created'],
            $result['skipped'],
            $result['deleted'],
            $extra,
        ));
    }

    $this->info(sprintf('Dev seed complete [%s].', (string) config('database.connections.wgw.database')));

    return Command::SUCCESS;
})->purpose('Shared local-dev seeder: calendars, notes, and contacts (pass app names to limit; --force recreates)');

Artisan::command('wgw:jmap:filenodes-reindex', function (FileNodeReindexer $reindexer): int {
    $result = $reindexer->reindexAll();
    $this->info(sprintf(
        'Indexed %d new node(s); tombstoned %d vanished node(s); pruned %d stale tombstone(s).',
        $result['indexed'],
        $result['tombstoned'],
        $result['pruned'],
    ));

    return Command::SUCCESS;
})->purpose('Backfill/reconcile the JMAP FileNode index against the drive (existing node ids are kept)');

Artisan::command('wgw:meet:sweep-reservations', function (MeetReservationService $reservations): int {
    $deleted = $reservations->sweepExpiredNeverActivated();
    $this->info(sprintf('Deleted %d never-activated expired Meet reservation(s).', $deleted));

    return Command::SUCCESS;
})->purpose('Prune never-activated Meet reservations whose expiresAt is past (null expiry is skipped)');

Artisan::command('wgw:rtc:prune', function (RtcHousekeepingService $housekeeping): int {
    $result = $housekeeping->sweep();
    $this->info(sprintf(
        'Pruned %d stale signaling peer(s); %d relay event(s).',
        $result['peers'],
        $result['relayEvents'],
    ));

    return Command::SUCCESS;
})->purpose('Sweep timed-out signaling peers and enforce 30-day retention on relay events');

Artisan::command('wgw:auth:prune-challenges', function (AuthChallengeService $challenges): int {
    $deleted = $challenges->pruneExpired();
    $this->info(sprintf('Deleted %d expired two-factor sign-in challenge(s).', $deleted));

    return Command::SUCCESS;
})->purpose('Delete two-factor sign-in challenges that expired more than an hour ago');

Artisan::command('wgw:link-previews:prune', function (LinkPreviewImageStore $images): int {
    $deleted = $images->prune(LinkPreviewImageStore::PRUNE_AFTER_DAYS);
    $this->info(sprintf('Deleted %d link preview image(s) unused for %d days.', $deleted, LinkPreviewImageStore::PRUNE_AFTER_DAYS));

    return Command::SUCCESS;
})->purpose('Delete outside link preview images and icons that no message used for 180 days');

Artisan::command('wgw:collab:prune', function (CollabUpdateLog $log): int {
    $deleted = $log->prune();
    $this->info(sprintf('Deleted %d collab epoch archive(s).', $deleted));

    return Command::SUCCESS;
})->purpose('Delete collab epoch archives outside the newest 3 of their document and older than 30 days, and unreferenced collab log blobs');

Artisan::command('wgw:notify:prune', function (NotificationRetention $retention): int {
    $deleted = $retention->prune();
    $this->info(sprintf('Deleted %d notification(s) older than %d days.', $deleted, NotificationRetention::KEEP_DAYS));

    return Command::SUCCESS;
})->purpose('Delete notifications older than 90 days, with the copy of a title or message they keep');

Artisan::command('wgw:dav-facts:prune', function (CalendarObjectFacts $facts, CardKindIndex $kinds, CardTextIndex $texts, AlarmChecks $alarms, TaskQueryIndex $taskQuery): int {
    $this->info(sprintf(
        'Removed the lookup rows of %d deleted calendar object(s), %d alarm check(s), the task query rows of %d deleted task object(s), the kinds of %d and the search text of %d deleted card(s).',
        $facts->prune(),
        $alarms->prune(),
        $taskQuery->prune(),
        $kinds->prune(),
        $texts->prune(),
    ));

    return Command::SUCCESS;
})->purpose('Delete the lookup rows of calendar objects and cards that no longer exist');

Artisan::command('wgw:availability:prune-cache', function (AvailabilityCachePruner $pruner): int {
    $result = $pruner->prune();
    $this->info(sprintf('Deleted %d expired availability cache file(s); kept %d.', $result['deleted'], $result['kept']));

    return Command::SUCCESS;
})->purpose('Delete expired Team availability cache files that are never read again');

Artisan::command('wgw:cache:prune-expired', function (ExpiredCacheEntryPruner $pruner): int {
    $store = config('cache.default');
    $result = $pruner->prune(is_string($store) ? $store : 'file');
    $this->info(sprintf('Deleted %d expired cache entr(ies); kept %d.', $result['deleted'], $result['kept']));

    return Command::SUCCESS;
})->purpose('Delete expired entries of the default cache store (file or database) that are never read again');

Artisan::command('wgw:jmap:blobs-gc {--max-seconds= : Stop starting hash steps after this many seconds (default: the step time limit, 60 on the CLI)}', function (JmapBlobMaintenance $maintenance): int {
    $maxSeconds = $this->option('max-seconds');
    if ($maxSeconds !== null && (! is_numeric($maxSeconds) || (int) $maxSeconds < 0)) {
        $this->error('--max-seconds must be a whole number of seconds, 0 or more.');

        return Command::INVALID;
    }
    $result = $maintenance->runFull($maxSeconds === null ? null : (int) $maxSeconds);
    $this->info(sprintf(
        'Deleted %d expired blob(s); retained %d referenced blob(s); expired %d assembl(ies) and %d staged copy(ies); swept %d temp file(s); stored %d pending content hash(es), %d still pending.',
        $result['blobsDeleted'],
        $result['blobsRetained'],
        $result['assembliesExpired'],
        $result['stagingExpired'],
        $result['tempFilesDeleted'],
        $result['hashesStored'],
        $result['hashesPending'],
    ));

    return Command::SUCCESS;
})->purpose('Delete expired, unreferenced JMAP blobs, assemblies, and staged copies, and hash files discovered on disk for a bounded time (domain references are never collected)');

Artisan::command('wgw:calendar:imip-poll', function (ImipMailboxPoller $poller): int {
    $polled = $poller->pollDue();
    $this->info(sprintf('Polled %d calendar reply mailbox(es).', $polled));

    return Command::SUCCESS;
})->purpose('Read invitation replies from the reply mailboxes users connected in Calendar settings (#1589)');

Artisan::command('wgw:mail:due', function (MailDueWork $work): int {
    $done = $work->run();
    $this->info(sprintf('Woke %d snoozed thread(s), sent %d scheduled message(s).', $done['woken'], $done['sent']));

    return 0;
})->purpose('Snoozed threads come back and drafts sent later go out when their time has come (#401)');

Artisan::command('wgw:mail:fetch', function (MailFetcher $fetcher): int {
    $fetched = $fetcher->fetchDue();
    $this->info(sprintf('Fetched %d mail account(s).', $fetched));

    return Command::SUCCESS;
})->purpose('Fetch new mail for the mail accounts whose turn has come (#401); the mail push source rings the readers');

Artisan::command('wgw:mail:repair-previews {--account= : Only this mail account id}', function (MailPreviewRepair $repair): int {
    $accounts = MailAccount::query()->when($this->option('account'), fn ($query, $id) => $query->whereKey((int) $id))->get();
    $total = 0;
    foreach ($accounts as $account) {
        $made = $repair->repair($account);
        $total += $made;
        $this->line(sprintf('Account %d: %d preview(s) made again.', $account->id, $made));
    }
    $this->info(sprintf('Made %d preview(s) again.', $total));

    return Command::SUCCESS;
})->purpose('Make list previews again now where they may show a sender\'s CSS or markup (#401); the fetcher does it on its own after an update');

Artisan::command('wgw:notify:due-alarms', function (AlertDueScheduler $scheduler): int {
    $fired = $scheduler->scan();
    $this->info(sprintf('Dispatched %d due alert event(s).', $fired));

    return Command::SUCCESS;
})->purpose('Scan VALARM display alarms that are due and fire WorkspaceEvents (idempotent)');

Artisan::command('wgw:notify:vapid-sweep', function (VapidPushService $push, PushFailureTally $failures): int {
    $failures->reset();
    $sent = $push->sweepDue();
    $this->info(sprintf('Swept VAPID fallback; sent %d payload(s).', $sent));

    if ($failures->hasFailures()) {
        $summary = $failures->summary();
        Log::warning('vapid_sweep_failures', ['sent' => $sent] + $summary);
        $this->warn(sprintf('%d push send(s) failed; see vapid_sweep_failures in the log.', $summary['failed']));
    }

    return Command::SUCCESS;
})->purpose('Send Web Push for local deliveries that were not acked in the 20s local-ack window');

Artisan::command('wgw:vapid-keys', function (InstallerVapidKeyGenerator $vapid): int {
    $vapid->ensureKeys();
    $this->info('VAPID keys are ready under the install data directory (wgw-content/keys/).');

    return Command::SUCCESS;
})->purpose('Create VAPID keys for Web Push when missing (idempotent)');

Artisan::command('wgw:check-dav-discovery', function (): int {
    if (! PublicAppUrl::isConfigured()) {
        $this->error('APP_URL is not a public origin, so this check cannot verify /.well-known discovery.');
        $this->warn('Set APP_URL to the hostname clients use, then run this command again.');

        return Command::FAILURE;
    }

    $davRoot = PublicAppUrl::to('/');
    $unreachable = false;
    $rejected = false;

    foreach (['caldav', 'carddav'] as $service) {
        $url = PublicAppUrl::to('/.well-known/'.$service);

        try {
            $response = Http::withoutRedirecting()->timeout(10)->get($url);
        } catch (Throwable $e) {
            $this->error("{$service}: request failed - ".$e->getMessage());
            $unreachable = true;

            continue;
        }

        $status = $response->status();
        $location = $response->header('Location');

        if (in_array($status, [301, 302, 307, 308], true) && $location !== '') {
            $this->info("{$service}: OK ({$status} -> {$location})");

            continue;
        }

        $this->error("{$service}: FAILED (HTTP {$status})");
        $rejected = true;
    }

    if (! $unreachable && ! $rejected) {
        return Command::SUCCESS;
    }

    $this->newLine();
    if ($unreachable && ! $rejected) {
        $this->warn('This server could not reach itself. Discovery may still work for clients.');
    } else {
        $this->warn('Automatic client discovery is not working on this installation.');
    }
    $this->warn('Users must enter the full DAV URL manually: '.$davRoot);
    $this->warn('If this server runs nginx, add:');
    $this->line('  location = /.well-known/caldav  { return 301 '.$davRoot.'; }');
    $this->line('  location = /.well-known/carddav { return 301 '.$davRoot.'; }');

    return Command::FAILURE;
})->purpose('Verify that /.well-known/caldav and /.well-known/carddav redirect to the DAV root (RFC 6764)');
