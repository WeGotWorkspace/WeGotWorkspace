<?php

declare(strict_types=1);

namespace Tests\Support;

use GuzzleHttp\Promise\PromiseInterface;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;

/**
 * A fake Google Workspace for the organization move (#2930): token endpoint, Directory,
 * Calendar (CalDAV + JSON), CardDAV, People, Tasks, Keep and Drive, with one person.
 * The recorded shapes come from the spike against a real trial Workspace.
 */
trait FakesGoogleWorkspace
{
    /** @var list<string> scopes the delegation entry lists */
    protected array $googleDelegated = [];

    /** @var array<string, mixed> mutable fake data */
    protected array $google = [];

    protected function googleKeyJson(): string
    {
        $key = openssl_pkey_new(['private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA]);
        openssl_pkey_export($key, $pem);

        return (string) json_encode([
            'type' => 'service_account',
            'project_id' => 'test-project',
            'private_key_id' => 'kid-1',
            'private_key' => $pem,
            'client_email' => 'mover@test-project.iam.gserviceaccount.com',
            'client_id' => '1234567890',
        ]);
    }

    protected function fakeGoogle(): void
    {
        $base = 'https://www.googleapis.com/auth/';
        $this->googleDelegated = [
            $base.'admin.directory.user.readonly', $base.'admin.directory.group.readonly',
            // Read-write only for calendar: the mover falls back.
            $base.'calendar', $base.'carddav', $base.'contacts.readonly', $base.'tasks.readonly',
            $base.'keep.readonly', $base.'drive.readonly',
        ];
        $this->google = [
            'event' => "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Google Inc//Google Calendar 70.9054//EN\r\nBEGIN:VEVENT\r\nDTSTART:20261221T090000Z\r\nDTEND:20261221T100000Z\r\nDTSTAMP:20261217T120000Z\r\nUID:ev1@google.com\r\nORGANIZER;CN=Dana:mailto:dana@acme.test\r\nATTENDEE;CN=Dana;PARTSTAT=ACCEPTED:mailto:dana@acme.test\r\nATTENDEE;CN=Guest;PARTSTAT=NEEDS-ACTION:mailto:guest@outside.example\r\nSUMMARY:Kickoff\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
            'card' => "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Jansen;Kees;;;\r\nFN:Kees Jansen\r\nUID:c1\r\nBDAY;VALUE=DATE,X-APPLE-OMIT-YEAR=1604:1604-12-24\r\nEND:VCARD\r\n",
            'file' => str_repeat('0123456789', 1000),
            // Shared drives: list of ['id' => ..., 'name' => ...]; permissions by drive id.
            'drives' => [],
            'permissions' => [],
        ];

        Http::fake(function (Request $request) {
            $url = $request->url();
            $path = (string) parse_url($url, PHP_URL_PATH);
            if (str_starts_with($url, 'https://oauth2.googleapis.com/token')) {
                return $this->googleToken($request);
            }
            $json = static fn (array $body, int $status = 200) => Http::response($body, $status);

            return match (true) {
                str_ends_with($path, '/admin/directory/v1/users') => $json(['users' => [
                    ['primaryEmail' => 'dana@acme.test', 'name' => ['fullName' => 'Dana Smit'], 'isAdmin' => true],
                ]]),
                str_ends_with($path, '/admin/directory/v1/groups') => $json(['groups' => []]),
                str_ends_with($path, '/calendar/v3/users/me/calendarList') => $json(['items' => [
                    ['id' => 'dana@acme.test', 'summary' => 'dana@acme.test', 'primary' => true, 'accessRole' => 'owner'],
                    ['id' => 'shared@group.calendar.google.com', 'summary' => 'Other', 'accessRole' => 'reader'],
                ]]),
                str_contains($path, '/calendar/v3/calendars/') => $json(['items' => [['eventType' => 'default'], ['eventType' => 'focusTime']]]),
                str_contains($url, 'apidata.googleusercontent.com/caldav') => Http::response(
                    '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:href>/caldav/v2/dana%40acme.test/events/ev1.ics</D:href><D:propstat><D:prop><D:getetag>"1"</D:getetag><C:calendar-data>'
                    .htmlspecialchars($this->google['event'], ENT_XML1).'</C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>',
                    207,
                ),
                str_contains($path, '/carddav/v1/principals/') && $request->method() === 'PROPFIND' => Http::response(
                    '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/carddav/v1/principals/dana@acme.test/lists/default/</d:href></d:response><d:response><d:href>/carddav/v1/principals/dana@acme.test/lists/default/c1</d:href></d:response></d:multistatus>',
                    207,
                ),
                str_contains($path, '/carddav/v1/principals/') => Http::response(
                    '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:response><d:href>/carddav/v1/principals/dana@acme.test/lists/default/c1</d:href><d:propstat><d:prop><card:address-data>'
                    .htmlspecialchars($this->google['card'], ENT_XML1)
                    .'</card:address-data></d:prop></d:propstat></d:response></d:multistatus>',
                    207,
                ),
                str_ends_with($path, '/v1/people/me/connections') => $json(['connections' => [[
                    'resourceName' => 'people/c99',
                    'metadata' => ['sources' => [['type' => 'CONTACT', 'id' => 'c1']]],
                    'memberships' => [['contactGroupMembership' => ['contactGroupResourceName' => 'contactGroups/g1']]],
                    'userDefined' => [['key' => 'Shoe size', 'value' => '44']],
                    'sipAddresses' => [['value' => 'kees@sip.example']],
                ]]]),
                str_ends_with($path, '/v1/contactGroups') => $json(['contactGroups' => [
                    ['resourceName' => 'contactGroups/g1', 'groupType' => 'USER_CONTACT_GROUP', 'name' => 'Klanten', 'formattedName' => 'Klanten'],
                    ['resourceName' => 'contactGroups/myContacts', 'groupType' => 'SYSTEM_CONTACT_GROUP', 'name' => 'myContacts'],
                ]]),
                str_ends_with($path, '/tasks/v1/users/@me/lists') => $json(['items' => [['id' => 'L1', 'title' => 'Mijn taken']]]),
                str_contains($path, '/tasks/v1/lists/') => $json(['items' => [
                    ['id' => 't1', 'title' => 'Offerte', 'status' => 'needsAction', 'updated' => '2026-12-17T10:00:00.000Z', 'due' => '2026-12-20T00:00:00.000Z'],
                    ['id' => 't2', 'title' => 'Bellen', 'status' => 'completed', 'updated' => '2026-12-17T10:00:00.000Z', 'completed' => '2026-12-17T11:00:00.000Z', 'parent' => 't1'],
                ]]),
                str_ends_with($path, '/v1/notes') => $json(['notes' => [
                    ['name' => 'notes/k1', 'title' => 'Boodschappen', 'createTime' => '2026-12-17T10:00:00Z', 'updateTime' => '2026-12-17T10:00:00Z',
                        'body' => ['list' => ['listItems' => [['text' => ['text' => 'Melk'], 'checked' => true], ['text' => ['text' => 'Brood']]]]]],
                    ['name' => 'notes/k2', 'title' => 'Weg', 'trashed' => true, 'createTime' => '2026-12-17T10:00:00Z'],
                ]]),
                str_ends_with($path, '/drive/v3/about') => ($this->google['drive_about_fails'] ?? false)
                    ? Http::response(['error' => ['code' => 400, 'message' => 'Bad Request']], 400)
                    : $json(['storageQuota' => ['usageInDrive' => '10000', 'limit' => '0']]),
                str_ends_with($path, '/drive/v3/files/root') => $json(['id' => 'ROOT']),
                str_ends_with($path, '/drive/v3/drives') => $json(['drives' => $this->google['drives']]),
                preg_match('#/drive/v3/files/([^/]+)/permissions$#', $path, $m) === 1 => $json(['permissions' => $this->google['permissions'][urldecode($m[1])] ?? []]),
                str_ends_with($path, '/drive/v3/files') && str_contains($url, 'driveId=') => $json(['files' => []]),
                str_ends_with($path, '/drive/v3/files') => $json(['files' => [
                    ['id' => 'F1', 'name' => 'Klanten/2026', 'mimeType' => 'application/vnd.google-apps.folder', 'parents' => ['ROOT']],
                    ['id' => 'F2', 'name' => 'data.bin', 'mimeType' => 'application/octet-stream', 'parents' => ['F1'], 'md5Checksum' => 'x', 'size' => '10000', 'modifiedTime' => $this->google['fileTime'] ?? '2026-12-17T10:00:00Z'],
                    ['id' => 'F3', 'name' => 'Plan', 'mimeType' => 'application/vnd.google-apps.document', 'parents' => ['F1'], 'modifiedTime' => '2026-12-17T10:00:00Z'],
                    ['id' => 'F4', 'name' => 'Formulier', 'mimeType' => 'application/vnd.google-apps.form', 'parents' => ['ROOT']],
                ]]),
                str_ends_with($path, '/files/F2') => Http::response($this->google['file'], 200),
                str_ends_with($path, '/files/F3/export') => Http::response('PK-docx-bytes', 200),
                default => Http::response(['error' => ['message' => 'unexpected '.$request->method().' '.$url]], 404),
            };
        });
    }

    private function googleToken(Request $request): PromiseInterface
    {
        $assertion = (string) ($request->data()['assertion'] ?? '');
        $parts = explode('.', $assertion);
        $claims = json_decode((string) base64_decode(strtr($parts[1] ?? '', '-_', '+/')), true);
        foreach (explode(' ', (string) ($claims['scope'] ?? '')) as $scope) {
            if (! in_array($scope, $this->googleDelegated, true)) {
                return Http::response(['error' => 'unauthorized_client', 'error_description' => 'Client is unauthorized to retrieve access tokens using this method.'], 401);
            }
        }

        return Http::response(['access_token' => 'ya29.fake-'.substr(md5($assertion), 0, 8), 'expires_in' => 3600]);
    }
}
