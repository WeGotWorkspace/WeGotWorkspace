<?php

declare(strict_types=1);

namespace App\Services\Admin;

use App\Dav\Server\WgwCardBackend;
use App\Models\Addressbook;
use App\Models\AddressBookShareDismissal;
use App\Models\GroupMember;
use App\Models\MailAccount;
use App\Models\Principal;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Chat\ChatGroupDefaultChannelProvisioner;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Contacts\AddressBookShareInvites;
use App\Services\Drive\DriveShareRevoker;
use App\Services\Drive\GroupFilesHomeProvisioner;
use App\Services\Installer\InstallerSeeder;
use App\Services\Mail\MailAccountStore;
use App\Services\Projects\DefaultProjectProvisioner;
use App\Services\Projects\ProjectTeamTeardown;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Teams\TeamMembershipReader;
use App\Services\Teams\TeamRoles;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Sabre\CalDAV\Backend\PDO as CalPDO;

final class AdminGroupManagementService
{
    public function __construct(
        private GroupDirectoryService $groups,
        private InstallerSeeder $installerSeeder,
        private UserCalendarCollectionsProvisioner $calendarCollections,
        private ChatGroupDefaultChannelProvisioner $chatDefaults,
        private AddressBookProvisioner $addressBooks,
        private AddressBookShareInvites $addressBookShares,
        private GroupFilesHomeProvisioner $groupFiles,
        private DriveShareRevoker $driveShares,
        private DefaultProjectProvisioner $defaultProjects,
        private ProjectTeamTeardown $projects,
    ) {}

    public function create(string $slug, string $displayName): string
    {
        $slug = $this->normalizeSlug($slug);
        $uri = AdminConstants::GROUP_PREFIX.$slug;

        if (Principal::query()->where('uri', $uri)->exists()) {
            throw new \InvalidArgumentException('That team already exists.');
        }

        $this->groupFiles->ensureForSlug($slug);
        $this->installerSeeder->ensureGroupsContainerPrincipal();

        Principal::query()->create([
            'uri' => $uri,
            'email' => null,
            'displayname' => $displayName !== '' ? $displayName : $slug,
        ]);

        $name = $displayName !== '' ? $displayName : $slug;
        $this->calendarCollections->ensureForGroupPrincipal($uri, $name);
        // Eager half of the group-default chat channel guarantee; the lazy
        // half (ChatChannelRepository::accessibleChatInstances) retro-fits
        // groups that predate the feature or were seeded outside this service.
        $this->chatDefaults->ensureForGroupSlugs([$slug]);
        $this->addressBooks->ensureForGroupPrincipal($uri, $name);
        // The Team's calendar, task list and notebook plus a new channel: "{Team name} Project" (#817).
        $this->defaultProjects->ensureForTeams([$slug]);

        return $uri;
    }

    /**
     * @param  list<string>|null  $members  Usernames or principal URIs
     */
    public function update(string $groupSlug, ?string $displayName, ?array $members): void
    {
        $uri = $this->groupUriFromSlug($groupSlug);
        $principal = Principal::query()->where('uri', $uri)->first();
        if ($principal === null) {
            throw new \InvalidArgumentException('Team not found.');
        }

        if ($displayName !== null) {
            $name = trim($displayName);
            $principal->displayname = $name !== '' ? $name : basename($uri);
            $principal->save();
        }

        if ($members !== null) {
            $this->groups->replaceMembers($uri, $members);
        }
    }

    /** Returns how many Projects went with the Team (#819). */
    public function delete(string $groupSlug): int
    {
        $uri = $this->groupUriFromSlug($groupSlug);
        $principal = Principal::query()->where('uri', $uri)->first();
        if ($principal === null) {
            throw new \InvalidArgumentException('Team not found.');
        }

        $this->deleteAddressBookShares($uri);
        $this->deleteDavCollections($uri);

        $slug = basename(str_replace('\\', '/', $uri));

        // Shares on the group's folder are revoked with the group, and grants to the group are
        // removed, so a later group with the same slug starts without them, whoever joins it.
        $projects = 0;
        DB::connection('wgw')->transaction(function () use ($principal, $slug, &$projects): void {
            GroupMember::query()
                ->where('principal_id', $principal->id)
                ->orWhere('member_id', $principal->id)
                ->delete();
            app(TeamMembershipReader::class)->forget();

            $principal->delete();
            app(TeamRoles::class)->removeTeam($slug);
            // Every Project of the Team, live or archived. Its collections went with the
            // Team's DAV collections above; its folder goes with the Team's files below.
            $projects = $this->projects->removeTeam($slug);

            $this->driveShares->revokeAllUnderPath('/groups/'.$slug);
            $this->driveShares->removeGrantsToGroup($slug);
        });

        $mailStore = app(MailAccountStore::class);
        $mailAccount = $mailStore->find(MailAccount::OWNER_TEAM, $slug);
        if ($mailAccount !== null) {
            $mailStore->delete($mailAccount);
        }

        $groupFiles = $this->groupFiles->pathForSlug($slug);
        if (is_dir($groupFiles)) {
            $this->deleteDirectory($groupFiles);
        }

        return $projects;
    }

    public function normalizeSlug(string $raw): string
    {
        $slug = strtolower(trim($raw));
        $slug = preg_replace('/[^a-z0-9_-]+/', '-', $slug) ?? '';
        $slug = trim($slug, '-');
        if (! preg_match('/^[a-z0-9][a-z0-9_-]{1,62}$/', $slug)) {
            throw new \InvalidArgumentException('Team slug must be 2–63 characters: lowercase letters, digits, underscore, or hyphen.');
        }

        return $slug;
    }

    private function deleteAddressBookShares(string $principalUri): void
    {
        $bookIds = array_values(Addressbook::query()
            ->where('principaluri', $principalUri)
            ->pluck('id')
            ->map(static fn (mixed $id): int => (int) $id)
            ->all());

        $this->addressBookShares->deleteGrantsForGroupPrincipal($principalUri, $bookIds);

        if ($bookIds !== []) {
            AddressBookShareDismissal::query()->whereIn('addressbookid', $bookIds)->delete();
        }
    }

    private function deleteDavCollections(string $principalUri): void
    {
        $pdo = DB::connection('wgw')->getPdo();

        if (Schema::connection('wgw')->hasTable('calendars')) {
            $caldav = new CalPDO($pdo);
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

    private function groupUriFromSlug(string $groupSlug): string
    {
        $groupSlug = trim($groupSlug);
        if (str_starts_with($groupSlug, AdminConstants::GROUP_PREFIX)) {
            return $groupSlug;
        }

        return AdminConstants::GROUP_PREFIX.$this->normalizeSlug($groupSlug);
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
