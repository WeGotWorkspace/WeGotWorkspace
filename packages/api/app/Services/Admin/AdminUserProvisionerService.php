<?php

declare(strict_types=1);

namespace App\Services\Admin;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Dav\Server\WgwCardBackend;
use App\Models\CalendarAvailabilityLink;
use App\Models\CalendarReplyMailbox;
use App\Models\GroupMember;
use App\Models\GuestIdentity;
use App\Models\GuestSignInLink;
use App\Models\MailAccount;
use App\Models\MailImageSender;
use App\Models\MailSignature;
use App\Models\Principal;
use App\Models\User;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\Mfa\UserMfaService;
use App\Services\Auth\UserSessionRevoker;
use App\Services\Drive\DriveShareRevoker;
use App\Services\Identity\EmailAddress;
use App\Services\Identity\PrincipalEmailGuard;
use App\Services\Identity\ReservedUsername;
use App\Services\Installer\InstallerSeeder;
use App\Services\Mail\MailAccountStore;
use App\Services\Mcp\McpConsentRecorder;
use App\Services\Projects\ProjectCollaborators;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Teams\TeamMembershipReader;
use App\Services\Teams\TeamRoles;
use App\Support\AppPaths;
use App\Support\WgwSettings;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

final class AdminUserProvisionerService
{
    public function __construct(
        private GroupDirectoryService $groups,
        private InstallerSeeder $installerSeeder,
        private AppPaths $paths,
        private UserSessionRevoker $sessions,
        private DriveShareRevoker $driveShares,
        private AdminRoleWriter $roles,
        private AppPasswordService $appPasswords,
        private UserMfaService $mfa,
        private PrincipalEmailGuard $emails,
    ) {}

    /**
     * @param  list<string>  $groupUris
     */
    public function create(
        string $username,
        string $password,
        string $displayName,
        ?string $email,
        array $groupUris,
        bool $isAdmin,
    ): void {
        $username = strtolower(trim($username));
        $this->assertUsername($username);
        $this->assertNotReservedNamespace($username);
        if (strlen($password) < 10) {
            throw new \InvalidArgumentException('Use a password of at least 10 characters.');
        }
        if (User::query()->where('username', $username)->exists()) {
            throw new \InvalidArgumentException('That username is already taken.');
        }
        $email = EmailAddress::normalize($email);
        $this->emails->assertAvailable($email);

        $cfg = WgwSettings::normalized();
        $enableCalendars = (bool) ($cfg[WgwSettings::CALENDAR_ENABLED] ?? true);
        $enableContacts = (bool) ($cfg[WgwSettings::CONTACTS_ENABLED] ?? true);

        $this->installerSeeder->seed(
            $username,
            $password,
            $displayName !== '' ? $displayName : $username,
            $email,
            $enableCalendars,
            $enableContacts,
            $isAdmin,
        );

        $this->syncGroupMemberships($username, $groupUris);
    }

    /**
     * @param  array{displayName?: string, email?: string, password?: string, groups?: list<string>, enabled?: bool, isAdmin?: bool}  $input
     */
    public function update(string $username, array $input, string $actingAdmin): void
    {
        $username = strtolower(trim($username));
        $this->assertUsername($username);
        $existing = User::query()->where('username', $username)->first();
        if ($existing === null) {
            throw new \InvalidArgumentException('User not found.');
        }
        if (! $existing->hasLocalCredentials()) {
            $this->assertKeepsNoLocalCredentials($existing, $input);
        }

        // Before any write, so a refused address leaves the rest of the user untouched.
        if (array_key_exists('email', $input)) {
            $this->emails->assertAvailable(EmailAddress::normalize($input['email']), $username);
        }

        // Refusals that read no database state also run before any write.
        if (array_key_exists('enabled', $input) && ! (bool) $input['enabled'] && $username === strtolower(trim($actingAdmin))) {
            throw new \InvalidArgumentException('You cannot disable your own account.');
        }
        if (array_key_exists('password', $input) && $input['password'] !== '' && strlen((string) $input['password']) < 10) {
            throw new \InvalidArgumentException('Use a password of at least 10 characters.');
        }

        // One transaction: a role change is refused before the principal is saved, and an email
        // rejected by the unique index rolls the role change back.
        DB::connection('wgw')->transaction(function () use ($username, $input, $actingAdmin): void {
            if (array_key_exists('isAdmin', $input)) {
                $this->roles->set($username, (bool) $input['isAdmin'], $actingAdmin);
            }

            if (array_key_exists('displayName', $input) || array_key_exists('email', $input)) {
                $principal = Principal::forUsername($username);
                if ($principal === null) {
                    throw new \InvalidArgumentException('No principal row for this user (contacts/calendars may be disabled).');
                }
                if (array_key_exists('displayName', $input)) {
                    $displayName = trim((string) $input['displayName']);
                    $principal->displayname = $displayName !== '' ? $displayName : null;
                }
                if (array_key_exists('email', $input)) {
                    $principal->email = EmailAddress::normalize($input['email']);
                }
                try {
                    $principal->save();
                } catch (UniqueConstraintViolationException $e) {
                    throw new \InvalidArgumentException(PrincipalEmailGuard::IN_USE_MESSAGE, 0, $e);
                }
            }
        });

        if (array_key_exists('enabled', $input)) {
            $enabled = (bool) $input['enabled'];
            User::query()->where('username', $username)->update(['enabled' => $enabled]);
            if (! $enabled) {
                $this->sessions->revokeAll($username);
            }
        }

        if (array_key_exists('password', $input) && $input['password'] !== '') {
            $hash = password_hash((string) $input['password'], PASSWORD_DEFAULT);
            User::query()->where('username', $username)->update(['digest' => $hash]);
            $this->sessions->revokeAll($username);
        }

        if (array_key_exists('groups', $input)) {
            $this->syncGroupMemberships($username, $input['groups']);
        }
    }

    public function delete(string $username): void
    {
        $username = strtolower(trim($username));
        $this->assertUsername($username);
        $this->roles->assertNotLastAdmin($username);

        $principalUri = 'principals/'.$username;
        $principal = Principal::query()->where('uri', $principalUri)->first();

        if ($principal !== null) {
            $pdo = DB::connection('wgw')->getPdo();

            if (Schema::connection('wgw')->hasTable('calendars')) {
                $caldav = app(WgwCalendarBackendFactory::class)->calBackend();
                foreach ($caldav->getCalendarsForUser($principalUri) as $cal) {
                    if (isset($cal['id']) && is_array($cal['id'])) {
                        $caldav->deleteCalendar($cal['id']);
                    }
                }
            }

            if (Schema::connection('wgw')->hasTable('addressbooks')) {
                $carddav = new WgwCardBackend($pdo);
                foreach ($carddav->getAddressBooksForUser($principalUri) as $book) {
                    if (isset($book['id'])) {
                        $carddav->deleteAddressBook((int) $book['id']);
                    }
                }
            }
        }

        // The user's shares are revoked and grants to the user removed with the account, so a
        // later account with the same username starts without them.
        DB::connection('wgw')->transaction(function () use ($principal, $principalUri, $username): void {
            if ($principal !== null) {
                $principalId = (int) $principal->id;
                GroupMember::query()
                    ->where('member_id', $principalId)
                    ->orWhere('principal_id', $principalId)
                    ->delete();
                app(TeamMembershipReader::class)->forget();

                Principal::query()
                    ->where('uri', $principalUri)
                    ->orWhere('uri', 'like', $principalUri.'/%')
                    ->delete();
            }

            app(TeamRoles::class)->removeUser($username);
            app(ProjectCollaborators::class)->removeUser($username);
            $this->driveShares->revokeAllUnderPath('/users/'.$username);
            $this->driveShares->revokeAllOwnedBy($username);
            $this->driveShares->removeGrantsToUser($username);
        });

        $this->sessions->revokeAll($username);
        User::query()->where('username', $username)->delete();
        CalendarReplyMailbox::query()->where('username', $username)->delete();
        app(MailAccountStore::class)->deleteOwner(MailAccount::OWNER_USER, $username);
        MailImageSender::query()->where('username', $username)->delete();
        MailSignature::query()->where('username', $username)->delete();
        CalendarAvailabilityLink::query()->where('principal_uri', 'principals/'.$username)->delete();
        $this->appPasswords->forgetUser($username);
        $this->mfa->forget($username);
        GuestIdentity::query()->where('username', $username)->delete();
        GuestSignInLink::query()->where('username', $username)->delete();
        app(McpConsentRecorder::class)->forgetUser($username);

        $userFiles = rtrim($this->paths->dataDir(), '/').'/files/users/'.$username;
        if (is_dir($userFiles)) {
            $this->deleteDirectory($userFiles);
        }
    }

    /**
     * @param  list<string>  $groupUris
     */
    private function syncGroupMemberships(string $username, array $groupUris): void
    {
        $desired = [];
        foreach ($groupUris as $groupUri) {
            $groupUri = trim((string) $groupUri);
            if ($groupUri === '' || ! str_starts_with($groupUri, 'principals/groups/')) {
                continue;
            }
            $desired[$groupUri] = true;
        }

        foreach ($this->groups->listGroupSummaries() as $group) {
            $groupUri = (string) $group['id'];
            $shouldBelong = isset($desired[$groupUri]);
            $members = $this->groups->memberPrincipalUris($groupUri);
            $isMember = in_array('principals/'.$username, $members, true);
            if ($shouldBelong === $isMember) {
                continue;
            }
            $this->groups->setMembership($groupUri, $username, $shouldBelong);
        }
    }

    /**
     * A person from another workspace (Epic #2569) and an invited guest (Epic #2840) have no local
     * password, no email in `principals` and never the administrator role. A guest's address lives
     * in `guest_identities`. Clearing a field is still fine.
     *
     * @param  array{email?: string, password?: string, isAdmin?: bool}  $input
     */
    private function assertKeepsNoLocalCredentials(User $existing, array $input): void
    {
        $who = $existing->isGuest() ? 'An invited guest' : 'A person from another workspace';
        $password = (string) ($input['password'] ?? '');
        $email = (string) ($input['email'] ?? '');
        if ($password !== '') {
            throw new \InvalidArgumentException($who.' cannot have a local password.');
        }
        if ($email !== '') {
            throw new \InvalidArgumentException($who.' cannot have an email address.');
        }
        if (($input['isAdmin'] ?? false) === true) {
            throw new \InvalidArgumentException($who.' cannot be an administrator.');
        }
    }

    /** `fed-` (Epic #2569) and `gst-` (Epic #2840) names are generated; nobody creates one by hand. */
    private function assertNotReservedNamespace(string $username): void
    {
        if (ReservedUsername::isReserved($username)) {
            throw new \InvalidArgumentException(ReservedUsername::refusal());
        }
    }

    private function assertUsername(string $username): void
    {
        if (! preg_match('/^[a-z0-9][a-z0-9_-]{1,62}$/', $username)) {
            throw new \InvalidArgumentException('Username must be 2–63 characters: lowercase letters, digits, underscore, or hyphen.');
        }
    }

    private function deleteDirectory(string $path): void
    {
        if (! is_dir($path)) {
            return;
        }
        $items = scandir($path);
        if ($items === false) {
            return;
        }
        foreach ($items as $item) {
            if ($item === '.' || $item === '..') {
                continue;
            }
            $full = $path.'/'.$item;
            if (is_dir($full)) {
                $this->deleteDirectory($full);
            } else {
                @unlink($full);
            }
        }
        @rmdir($path);
    }
}
