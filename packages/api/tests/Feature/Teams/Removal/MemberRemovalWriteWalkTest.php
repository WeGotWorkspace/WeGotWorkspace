<?php

declare(strict_types=1);

namespace Tests\Feature\Teams\Removal;

use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Str;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2887: what C may write into the Team and the Project while a member, and that every write
 * is refused after removal, and that C's JMAP `/changes` never carries what happened after.
 */
final class MemberRemovalWriteWalkTest extends WgwDatabaseTestCase
{
    use ReadsTeamContent;
    use TeamRemovalWorld;

    protected function setUp(): void
    {
        parent::setUp();
        $this->seedContentBeforeC();
    }

    public function test_c_reads_and_writes_every_app_as_a_member_and_is_refused_after_removal(): void
    {
        $this->addToTeam('fred');
        $this->assertAll(true, $this->writes('fred', 'member'), 'member writes');

        $this->removeFromTeam('fred');

        $this->assertAll(false, $this->writes('fred', 'removed'), 'removed writes');
        $this->assertAll(true, $this->writes('dave', 'colleague'), 'B still writes');
    }

    public function test_c_changes_feeds_carry_the_content_while_a_member_and_nothing_made_after_removal(): void
    {
        $before = $this->changeStates('fred');
        $this->addToTeam('fred');

        $this->assertStringContainsString('walk-event', $this->changed('fred', $before)['calendar events'], 'a member sees earlier events in /changes');
        $this->assertStringContainsString('walk-card', $this->changed('fred', $before)['contact cards']);
        $this->assertStringContainsString($this->made['note'], $this->changed('fred', $before)['notes']);

        $afterJoin = $this->changeStates('fred');
        $this->removeFromTeam('fred');
        $this->writes('bob', 'after-removal');

        foreach ($this->changed('fred', $afterJoin) as $feed => $json) {
            $this->assertStringNotContainsString('after-removal', $json, $feed.' /changes after removal');
        }
        foreach ($this->changed('fred', $before) as $feed => $json) {
            $this->assertStringNotContainsString('walk', $json, $feed.' /changes since before C joined, after removal');
        }
    }

    /** @return array<string, bool> true where $user's write was accepted */
    protected function writes(string $user, string $tag): array
    {
        $uid = 'w-'.$tag.'-'.$user;
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Test//EN\r\nBEGIN:VEVENT\r\nUID:{$uid}\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:{$uid}\r\nDTSTART:20300304T100000Z\r\nDTEND:20300304T103000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:{$uid}\r\nFN:{$uid}\r\nN:{$uid};;;;\r\nEND:VCARD\r\n";
        // Before the calls below: asUser() sets the bearer of the next request on this very test.
        $etag = $this->taskEtag();
        $ok = static fn (int $status): bool => $status >= 200 && $status < 300;

        return [
            'dav event' => $ok($this->dav($user, 'PUT', '/calendars/'.$user.'/team~t1~'.$this->resource('calendarId').'/'.$uid.'.ics', $ics, ['CONTENT_TYPE' => 'text/calendar'])->getStatusCode()),
            'dav contact' => $ok($this->dav($user, 'PUT', '/addressbooks/'.$user.'/team~t1~default/'.$uid.'.vcf', $vcard, ['CONTENT_TYPE' => 'text/vcard'])->getStatusCode()),
            'dav file' => $ok($this->dav($user, 'PUT', '/files/groups/t1/Launch/'.$uid.'.md', '# '.$uid, ['CONTENT_TYPE' => 'text/markdown'])->getStatusCode()),
            'dav file delete' => $ok($this->dav($user, 'DELETE', '/files/groups/t1/Launch/'.$uid.'.md')->getStatusCode()),
            'rest task' => $ok($this->asUser($user)->postJson('/api/v1/tasks/items', ['title' => $uid, 'taskListIds' => [$this->resource('taskListId') => true]])->status()),
            'rest task edit' => $ok($this->asUser($user)->patchJson('/api/v1/tasks/items/'.rawurlencode($this->made['task']), ['title' => 'Walk task'], ['If-Match' => $etag])->status()),
            'rest note' => $ok($this->asUser($user)->postJson('/api/v1/notes/items', ['notebookId' => $this->resource('notebookId'), 'title' => $uid, 'body' => $uid])->status()),
            'rest chat message' => $ok($this->asUser($user)->postJson('/api/v1/chat/channels/'.$this->resource('channelId').'/messages', ['id' => (string) Str::ulid(), 'body' => $uid])->status()),
            'rest doc comment' => $ok($this->asUser($user)->postJson('/api/v1/files/threads?path='.urlencode('/groups/t1/Launch/plan.md'), ['id' => (string) Str::ulid(), 'kind' => 'comment', 'body' => $uid, 'anchorText' => 'Walk'])->status()),
            'jmap event' => $this->jmapCreates($user, JmapCapabilities::CALENDARS, 'CalendarEvent/set', ['calendarIds' => [$this->resource('calendarId') => true], 'title' => $uid, 'start' => '2030-03-05T10:00:00', 'duration' => 'PT30M', 'timeZone' => 'UTC']),
        ];
    }

    /** @param array<string, mixed> $create */
    private function jmapCreates(string $user, string $capability, string $method, array $create): bool
    {
        $response = $this->jmapCall($user, $capability, [[$method, ['accountId' => $user, 'create' => ['c' => $create]], 'c']]);

        return isset($response['created']['c']);
    }

    /** @return array<string, string> the current JMAP state per feed, for $user */
    private function changeStates(string $user): array
    {
        $state = fn (string $capability, string $method): string => (string) $this->jmapCall($user, $capability, [[$method, ['accountId' => $user, 'ids' => []], 'c']])['state'];

        return [
            'calendar events' => $state(JmapCapabilities::CALENDARS, 'CalendarEvent/get'),
            'contact cards' => $state(JmapCapabilities::CONTACTS, 'ContactCard/get'),
            'notes' => $state(JmapCapabilities::NOTES, 'Note/get'),
        ];
    }

    /**
     * @param  array<string, string>  $since
     * @return array<string, string> the `/changes` answer of each feed since that state, as JSON
     */
    private function changed(string $user, array $since): array
    {
        $feeds = [
            'calendar events' => [JmapCapabilities::CALENDARS, 'CalendarEvent/changes'],
            'contact cards' => [JmapCapabilities::CONTACTS, 'ContactCard/changes'],
            'notes' => [JmapCapabilities::NOTES, 'Note/changes'],
        ];
        $out = [];
        foreach ($feeds as $feed => [$capability, $method]) {
            $out[$feed] = (string) json_encode($this->jmapCall($user, $capability, [[$method, ['accountId' => $user, 'sinceState' => $since[$feed]], 'c']]));
        }

        return $out;
    }

    private function taskEtag(): string
    {
        return (string) $this->asUser('bob')->getJson('/api/v1/tasks/items/'.rawurlencode($this->made['task']))->headers->get('ETag');
    }
}
