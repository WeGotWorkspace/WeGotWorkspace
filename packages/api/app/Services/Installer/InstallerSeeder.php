<?php

declare(strict_types=1);

namespace App\Services\Installer;

use App\Models\Principal;
use App\Models\User;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Identity\EmailAddress;
use App\Services\Identity\PrincipalEmailGuard;
use App\Support\AppPaths;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;

final class InstallerSeeder
{
    public function __construct(
        private AppPaths $paths,
        private UserCalendarCollectionsProvisioner $calendarCollections,
        private AddressBookProvisioner $addressBooks,
        private PrincipalEmailGuard $emails,
    ) {}

    public function seed(
        string $username,
        string $password,
        string $displayName,
        ?string $email,
        bool $enableCalendars,
        bool $enableContacts,
        bool $isAdmin = false,
    ): void {
        $email = EmailAddress::normalize($email);
        if ($email === null) {
            // The default is skipped when taken, so claiming it cannot block a future account.
            $default = $username.'@localhost';
            $email = $this->emails->isTaken($default) ? null : $default;
        }
        $hash = password_hash($password, PASSWORD_DEFAULT);

        $principalUri = 'principals/'.$username;
        // One transaction, so a principal rejected by the email index leaves no user behind.
        try {
            DB::connection('wgw')->transaction(function () use ($username, $hash, $isAdmin, $principalUri, $email, $displayName): void {
                User::query()->create([
                    'username' => $username,
                    'digesta1' => '',
                    'digest' => $hash,
                    'is_admin' => $isAdmin,
                ]);

                Principal::query()->create([
                    'uri' => $principalUri,
                    'email' => $email,
                    'displayname' => $displayName,
                ]);
            });
        } catch (UniqueConstraintViolationException $e) {
            if ($email !== null && $this->emails->isTaken($email)) {
                throw new \InvalidArgumentException(PrincipalEmailGuard::IN_USE_MESSAGE, 0, $e);
            }
            throw $e;
        }

        $this->provisionHomes($username, $principalUri, $displayName, $enableCalendars, $enableContacts);
    }

    /**
     * The account of a person who signs in from another workspace (Epic #2569): no password that
     * can verify, no email, `origin` federated. Calendars, contacts and the files folder are
     * provisioned like any account's.
     */
    public function seedFederated(string $username, string $displayName, bool $enableCalendars, bool $enableContacts): void
    {
        $principalUri = 'principals/'.$username;
        DB::connection('wgw')->transaction(function () use ($username, $displayName, $principalUri): void {
            User::query()->create([
                'username' => $username,
                'digesta1' => '',
                'digest' => '',
                'is_admin' => false,
                'origin' => User::ORIGIN_FEDERATED,
            ]);

            Principal::query()->create([
                'uri' => $principalUri,
                'email' => null,
                'displayname' => $displayName,
            ]);
        });

        $this->provisionHomes($username, $principalUri, $displayName, $enableCalendars, $enableContacts);
    }

    private function provisionHomes(string $username, string $principalUri, string $displayName, bool $enableCalendars, bool $enableContacts): void
    {
        if ($enableCalendars) {
            Principal::query()->firstOrCreate(
                ['uri' => $principalUri.'/calendar-proxy-read'],
                ['email' => null, 'displayname' => null],
            );
            Principal::query()->firstOrCreate(
                ['uri' => $principalUri.'/calendar-proxy-write'],
                ['email' => null, 'displayname' => null],
            );

            $this->calendarCollections->ensureForPrincipal($principalUri);
        }

        if ($enableContacts) {
            $this->addressBooks->ensureForPrincipal($principalUri, $displayName);
        }

        $this->ensureUserFilesDirectory($username);
        $this->ensureGroupsContainerPrincipal();
    }

    public function ensureGroupsContainerPrincipal(): void
    {
        Principal::query()->firstOrCreate(
            ['uri' => AdminConstants::GROUP_CONTAINER_URI],
            ['email' => null, 'displayname' => 'Groups'],
        );
    }

    private function ensureUserFilesDirectory(string $username): void
    {
        $path = rtrim($this->paths->dataDir(), '/').'/files/users/'.$username;
        if (is_dir($path)) {
            return;
        }
        if (! @mkdir($path, 0775, true) && ! is_dir($path)) {
            throw new \RuntimeException('Could not create user files directory for '.$username.'.');
        }
    }
}
