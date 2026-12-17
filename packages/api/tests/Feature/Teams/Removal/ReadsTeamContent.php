<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Services\Jmap\JmapCapabilities;

/**
 * What one user can reach of the content `seedContentBeforeC()` made, per app and surface.
 * Each probe is true when the content is reachable and false when the surface refuses or
 * answers as if it were not there. Used with {@see TeamRemovalWorld}.
 */
trait ReadsTeamContent
{
    private const CAL_XML = '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>';

    private const CARD_XML = '<?xml version="1.0"?><c:addressbook-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/></d:prop></c:addressbook-query>';

    private const SYNC_XML = '<?xml version="1.0"?><d:sync-collection xmlns:d="DAV:"><d:sync-token/><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>';

    private const PROP_XML = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>';

    /** @return array<string, bool> every DAV read of $user on the Team's and the Project's collections */
    protected function davReads(string $user): array
    {
        $project = '/calendars/'.$user.'/team~t1~'.$this->resource('calendarId').'/';
        $tasks = '/calendars/'.$user.'/team~t1~'.$this->resource('taskListId').'/';
        $notes = '/calendars/'.$user.'/team~t1~'.$this->resource('notebookId').'/';
        $book = '/addressbooks/'.$user.'/team~t1~default/';
        $xml = ['CONTENT_TYPE' => 'application/xml'];

        $multi = fn (string $method, string $path, string $body, string $needle = ''): bool => $this->dav($user, $method, $path, $body, $xml, '1')->getStatusCode() === 207
            && str_contains($this->davBody($this->dav($user, $method, $path, $body, $xml, '1')), $needle);

        return [
            'calendar propfind' => $multi('PROPFIND', $project, self::PROP_XML),
            'calendar report' => $multi('REPORT', $project, self::CAL_XML, 'walk-event.ics'),
            'calendar sync-collection' => $multi('REPORT', $project, self::SYNC_XML, 'walk-event.ics'),
            'calendar get' => str_contains($this->davBody($this->dav($user, 'GET', $project.'walk-event.ics')), 'Walk event'),
            'tasks propfind' => $multi('PROPFIND', $tasks, self::PROP_XML),
            'notes propfind' => $multi('PROPFIND', $notes, self::PROP_XML),
            'contacts propfind' => $multi('PROPFIND', $book, self::PROP_XML),
            'contacts report' => $multi('REPORT', $book, self::CARD_XML, 'walk-card.vcf'),
            'contacts sync-collection' => $multi('REPORT', $book, self::SYNC_XML, 'walk-card.vcf'),
            'contacts get' => str_contains($this->davBody($this->dav($user, 'GET', $book.'walk-card.vcf')), 'Walk Contact'),
            'files propfind' => $multi('PROPFIND', '/files/groups/t1/Launch/', self::PROP_XML, 'plan.md'),
            'files get' => str_contains($this->davBody($this->dav($user, 'GET', '/files/groups/t1/Launch/plan.md')), 'Walk plan'),
            'home lists the collections' => str_contains($this->davBody($this->dav($user, 'PROPFIND', '/calendars/'.$user.'/', self::PROP_XML, $xml, '1')), 'team~t1~'),
        ];
    }

    /** @return array<string, bool> the REST reads of $user */
    protected function restReads(string $user): array
    {
        $get = fn (string $path) => $this->asUser($user)->getJson($path);
        $has = static fn ($response, string $needle): bool => $response->status() === 200 && str_contains((string) $response->getContent(), $needle);

        return [
            'tasks item' => $get('/api/v1/tasks/items/'.rawurlencode($this->made['task']))->status() === 200,
            'tasks list' => in_array($this->resource('taskListId'), $this->idsOf($user, '/api/v1/tasks/tasklists'), true),
            'notes item' => $get('/api/v1/notes/items/'.rawurlencode($this->made['note']))->status() === 200,
            'notes list' => in_array($this->resource('notebookId'), $this->idsOf($user, '/api/v1/notes/notebooks'), true),
            'chat messages' => $has($get('/api/v1/chat/channels/'.$this->resource('channelId').'/messages'), 'walk message'),
            'chat channels' => in_array($this->resource('channelId'), $this->idsOf($user, '/api/v1/chat/channels'), true),
            'drive children' => $has($get('/api/v1/files/children?path='.urlencode('/groups/t1/Launch')), 'plan.md'),
            'doc comments' => $has($get('/api/v1/files/threads?path='.urlencode('/groups/t1/Launch/plan.md')), 'walk comment'),
            'search event' => $has($get('/api/v1/search/results?q=Walk'), 'prj-launch|walk-event.ics'),
            'search contact' => $has($get('/api/v1/search/results?q=Walk'), 'walk-card.vcf'),
            'search note' => $has($get('/api/v1/search/results?q=Walk'), 'prj-launch-notes'),
        ];
    }

    /** @return array<string, bool> the JMAP reads of $user */
    protected function jmapReads(string $user): array
    {
        $listed = fn (string $capability, string $method, array $args): bool => ($this->jmapCall($user, $capability, [[$method, ['accountId' => $user] + $args, 'c']])['list'] ?? []) !== [];
        $queriedLike = fn (string $capability, string $method, string $needle): bool => str_contains(json_encode($this->jmapCall($user, $capability, [[$method, ['accountId' => $user], 'c']])['ids'] ?? []), $needle);
        $queried = fn (string $capability, string $method, string $needle): bool => in_array($needle, array_map('strval', (array) ($this->jmapCall($user, $capability, [[$method, ['accountId' => $user], 'c']])['ids'] ?? [])), true);
        $named = fn (string $capability, string $method, array $args, string $needle): bool => str_contains(json_encode($this->jmapCall($user, $capability, [[$method, ['accountId' => $user] + $args, 'c']])['list'] ?? []), $needle);

        return [
            'calendar events' => $queriedLike(JmapCapabilities::CALENDARS, 'CalendarEvent/query', 'walk-event'),
            'calendars' => $named(JmapCapabilities::CALENDARS, 'Calendar/get', ['ids' => null], 'prj-launch'),
            'contact cards' => $queriedLike(JmapCapabilities::CONTACTS, 'ContactCard/query', 'walk-card'),
            'address books' => $named(JmapCapabilities::CONTACTS, 'AddressBook/get', ['ids' => null], 'group-t1'),
            'notes' => $queried(JmapCapabilities::NOTES, 'Note/query', $this->made['note']),
            'chat message' => $listed(JmapCapabilities::CHAT, 'ChatMessage/get', ['ids' => [$this->made['message']]]),
            'file nodes' => $listed(JmapCapabilities::FILENODE, 'FileNode/get', ['ids' => [$this->resource('driveFolderId')]]),
        ];
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return array<string, mixed>
     */
    protected function jmapCall(string $user, string $capability, array $calls): array
    {
        return (array) $this->asUser($user)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, $capability],
            'methodCalls' => $calls,
        ])->assertOk()->json('methodResponses.0.1');
    }

    /** @return list<string> */
    protected function idsOf(string $user, string $path): array
    {
        $response = $this->asUser($user)->getJson($path);

        return $response->status() === 200 ? array_map('strval', array_column((array) $response->json('list'), 'id')) : [];
    }

    /**
     * @param  array<string, bool>  $reads
     */
    protected function assertAll(bool $expected, array $reads, string $when): void
    {
        $wrong = array_keys(array_filter($reads, static fn (bool $seen): bool => $seen !== $expected));
        $this->assertSame([], $wrong, $when.': '.($expected ? 'unreachable but should be reachable' : 'still reachable'));
    }
}
