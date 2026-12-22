<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Google;

use App\Services\GoogleMigration\Client\GoogleHttp;

/**
 * Read side of the Google Workspace move (#2930): everything the movers need, as one person
 * under domain-wide delegation. Calendar and contacts come raw from Google's CalDAV/CardDAV
 * (stored ICS/vCard, overrides intact); the JSON APIs only add what DAV leaves out.
 */
final class GoogleWorkspaceReader
{
    public const DRIVE = 'https://www.googleapis.com/drive/v3';

    public const VCARD_BATCH = 100;

    private const CALDAV = 'https://apidata.googleusercontent.com/caldav/v2/';

    private const CARDDAV = 'https://www.googleapis.com/carddav/v1/principals/';

    private const DRIVE_FIELDS = 'nextPageToken,files(id,name,mimeType,parents,size,md5Checksum,modifiedTime,shared,trashed,shortcutDetails,driveId)';

    public function __construct(private readonly GoogleHttp $http) {}

    public function http(): GoogleHttp
    {
        return $this->http;
    }

    /**
     * @return list<array{email: string, name: string, aliases: list<string>, suspended: bool, isAdmin: bool}>
     */
    public function users(string $admin): array
    {
        $users = $this->http->paged($admin, 'directory', 'https://admin.googleapis.com/admin/directory/v1/users', 'users', [
            'customer' => 'my_customer',
            'maxResults' => 500,
            'orderBy' => 'email',
        ]);

        return array_values(array_map(static fn (array $u): array => [
            'email' => strtolower((string) $u['primaryEmail']),
            'name' => (string) ($u['name']['fullName'] ?? $u['primaryEmail']),
            'aliases' => array_values(array_filter((array) ($u['aliases'] ?? []), 'is_string')),
            'suspended' => (bool) ($u['suspended'] ?? false),
            'isAdmin' => (bool) ($u['isAdmin'] ?? false),
        ], array_filter($users, static fn (array $u): bool => is_string($u['primaryEmail'] ?? null))));
    }

    /**
     * @return list<array{email: string, name: string, members: list<string>}>
     */
    public function groups(string $admin): array
    {
        $groups = $this->http->paged($admin, 'directory', 'https://admin.googleapis.com/admin/directory/v1/groups', 'groups', [
            'customer' => 'my_customer',
            'maxResults' => 200,
        ]);
        $out = [];
        foreach ($groups as $g) {
            // Google's own dynamic system groups have no address.
            if (! str_contains((string) ($g['email'] ?? ''), '@')) {
                continue;
            }
            $members = $this->http->paged($admin, 'directory', 'https://admin.googleapis.com/admin/directory/v1/groups/'.rawurlencode((string) $g['id']).'/members', 'members');
            $out[] = [
                'email' => strtolower((string) ($g['email'] ?? '')),
                'name' => (string) ($g['name'] ?? $g['email'] ?? ''),
                'members' => array_values(array_map(
                    static fn (array $m): string => strtolower((string) $m['email']),
                    array_filter($members, static fn (array $m): bool => ($m['type'] ?? '') === 'USER' && is_string($m['email'] ?? null)),
                )),
            ];
        }

        return $out;
    }

    /**
     * Calendars the person owns; shared-in calendars move with their owner.
     *
     * @return list<array<string, mixed>>
     */
    public function calendars(string $subject): array
    {
        return $this->http->paged($subject, 'calendar', 'https://www.googleapis.com/calendar/v3/users/me/calendarList', 'items', ['showHidden' => 'true']);
    }

    /**
     * Raw ICS objects of one calendar, from Google CalDAV.
     *
     * @return list<string>
     */
    public function calendarObjects(string $subject, string $calendarId): array
    {
        $body = '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
            .'<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>';
        $xml = $this->http->dav($subject, 'calendar', 'REPORT', self::CALDAV.rawurlencode($calendarId).'/events/', $body);

        return array_column(DavMultistatus::parse($xml, 'calendar-data'), 'data');
    }

    /**
     * Event types and colours the ICS leaves out, for the report.
     *
     * @return array<string, int>
     */
    public function calendarExtras(string $subject, string $calendarId): array
    {
        $events = $this->http->paged($subject, 'calendar', 'https://www.googleapis.com/calendar/v3/calendars/'.rawurlencode($calendarId).'/events', 'items', [
            'maxResults' => 2500,
            'fields' => 'nextPageToken,items(eventType,colorId)',
        ]);
        $extras = [];
        foreach ($events as $e) {
            $type = (string) ($e['eventType'] ?? 'default');
            if ($type !== 'default') {
                $extras['eventType:'.$type] = ($extras['eventType:'.$type] ?? 0) + 1;
            }
            if (isset($e['colorId'])) {
                $extras['colorId'] = ($extras['colorId'] ?? 0) + 1;
            }
        }

        return $extras;
    }

    /**
     * Hrefs of the person's contacts. Google CardDAV refuses addressbook-query (400), so list
     * hrefs with PROPFIND and fetch them with multiget in batches of VCARD_BATCH.
     *
     * @return list<string>
     */
    public function vcardHrefs(string $subject): array
    {
        $url = self::CARDDAV.rawurlencode($subject).'/lists/default/';
        $list = $this->http->dav($subject, 'contacts', 'PROPFIND', $url, '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>');

        return array_values(array_filter(DavMultistatus::hrefs($list), static fn (string $h): bool => ! str_ends_with($h, '/')));
    }

    /**
     * Raw vCards for one multiget batch.
     *
     * @param  list<string>  $hrefs
     * @return list<array{href: string, data: string}>
     */
    public function vcardBatch(string $subject, array $hrefs): array
    {
        $url = self::CARDDAV.rawurlencode($subject).'/lists/default/';
        $body = '<?xml version="1.0"?><c:addressbook-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">'
            .'<d:prop><d:getetag/><c:address-data/></d:prop>'
            .implode('', array_map(static fn (string $h): string => '<d:href>'.htmlspecialchars($h, ENT_XML1).'</d:href>', $hrefs))
            .'</c:addressbook-multiget>';

        return DavMultistatus::parse($this->http->dav($subject, 'contacts', 'REPORT', $url, $body), 'address-data');
    }

    /**
     * People API: the fields CardDAV drops (groups, userDefined, SIP), keyed by the CONTACT
     * source id, which is the vCard UID on Google's CardDAV.
     *
     * @return array{people: array<string, array<string, mixed>>, groups: array<string, string>}
     */
    public function peopleExtras(string $subject): array
    {
        $people = $this->http->paged($subject, 'people', 'https://people.googleapis.com/v1/people/me/connections', 'connections', [
            'personFields' => 'metadata,memberships,userDefined,sipAddresses',
            'pageSize' => 1000,
        ]);
        $groups = $this->http->paged($subject, 'people', 'https://people.googleapis.com/v1/contactGroups', 'contactGroups', ['pageSize' => 1000]);
        $groupNames = [];
        foreach ($groups as $g) {
            if (($g['groupType'] ?? '') === 'USER_CONTACT_GROUP' && is_string($g['resourceName'] ?? null)) {
                $groupNames[$g['resourceName']] = (string) ($g['formattedName'] ?? $g['name'] ?? '');
            }
        }
        $byId = [];
        foreach ($people as $p) {
            foreach ((array) ($p['metadata']['sources'] ?? []) as $source) {
                if (is_array($source) && ($source['type'] ?? '') === 'CONTACT' && is_string($source['id'] ?? null)) {
                    $byId[$source['id']] = $p;
                }
            }
        }

        return ['people' => $byId, 'groups' => $groupNames];
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function taskLists(string $subject): array
    {
        return $this->http->paged($subject, 'tasks', 'https://tasks.googleapis.com/tasks/v1/users/@me/lists', 'items', ['maxResults' => 100]);
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function tasks(string $subject, string $listId): array
    {
        return $this->http->paged($subject, 'tasks', 'https://tasks.googleapis.com/tasks/v1/lists/'.rawurlencode($listId).'/tasks', 'items', [
            'showCompleted' => 'true',
            'showHidden' => 'true',
            'maxResults' => 100,
        ]);
    }

    /**
     * Keep notes that are not trashed. Keep's list filter is unreliable, so filter here.
     *
     * @return list<array<string, mixed>>
     */
    public function keepNotes(string $subject): array
    {
        return array_values(array_filter(
            $this->http->paged($subject, 'keep', 'https://keep.googleapis.com/v1/notes', 'notes', ['pageSize' => 100]),
            static fn (array $n): bool => ! (bool) ($n['trashed'] ?? false),
        ));
    }

    public function driveRootId(string $subject): string
    {
        return (string) ($this->http->getJson($subject, 'drive', self::DRIVE.'/files/root', ['fields' => 'id'])['id'] ?? '');
    }

    /**
     * @return array{usage: int, limit: int}
     */
    public function driveUsage(string $subject): array
    {
        $about = $this->http->getJson($subject, 'drive', self::DRIVE.'/about', ['fields' => 'storageQuota']);

        return [
            'usage' => (int) ($about['storageQuota']['usageInDrive'] ?? $about['storageQuota']['usage'] ?? 0),
            'limit' => (int) ($about['storageQuota']['limit'] ?? 0),
        ];
    }

    /**
     * Files the person owns (not trashed).
     *
     * @return list<array<string, mixed>>
     */
    public function ownedFiles(string $subject): array
    {
        return $this->http->paged($subject, 'drive', self::DRIVE.'/files', 'files', [
            'q' => "'me' in owners and trashed = false",
            'fields' => self::DRIVE_FIELDS,
            'pageSize' => 1000,
            'corpora' => 'user',
        ]);
    }

    /**
     * @return list<array{id: string, name: string}>
     */
    public function sharedDrives(string $admin): array
    {
        $drives = $this->http->paged($admin, 'drive', self::DRIVE.'/drives', 'drives', ['useDomainAdminAccess' => 'true', 'pageSize' => 100]);

        return array_map(static fn (array $d): array => ['id' => (string) $d['id'], 'name' => (string) ($d['name'] ?? '')], $drives);
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function sharedDriveFiles(string $subject, string $driveId): array
    {
        return $this->http->paged($subject, 'drive', self::DRIVE.'/files', 'files', [
            'q' => 'trashed = false',
            'fields' => self::DRIVE_FIELDS,
            'pageSize' => 1000,
            'corpora' => 'drive',
            'driveId' => $driveId,
            'supportsAllDrives' => 'true',
            'includeItemsFromAllDrives' => 'true',
        ]);
    }

    /**
     * @return list<array{type: string, role: string, email: string}>
     */
    public function permissions(string $subject, string $fileId, bool $domainAdmin = false): array
    {
        $query = ['fields' => 'nextPageToken,permissions(type,role,emailAddress,domain)', 'supportsAllDrives' => 'true'];
        if ($domainAdmin) {
            $query['useDomainAdminAccess'] = 'true';
        }
        $perms = $this->http->paged($subject, 'drive', self::DRIVE.'/files/'.rawurlencode($fileId).'/permissions', 'permissions', $query);

        return array_map(static fn (array $p): array => [
            'type' => (string) ($p['type'] ?? ''),
            'role' => (string) ($p['role'] ?? ''),
            'email' => strtolower((string) ($p['emailAddress'] ?? $p['domain'] ?? '')),
        ], $perms);
    }

    public function downloadFile(string $subject, string $fileId, string $toPath): int
    {
        return $this->http->download($subject, 'drive', self::DRIVE.'/files/'.rawurlencode($fileId), $toPath, ['alt' => 'media', 'supportsAllDrives' => 'true']);
    }

    public function exportFile(string $subject, string $fileId, string $mime, string $toPath): int
    {
        return $this->http->download($subject, 'drive', self::DRIVE.'/files/'.rawurlencode($fileId).'/export', $toPath, ['mimeType' => $mime]);
    }
}
