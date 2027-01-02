<?php

declare(strict_types=1);

namespace Tests\Feature\Dav;

use App\Dav\SabreServerFactory;
use App\Dav\Server\WgwCalendarBackendFactory;
use App\Exceptions\ApiHttpException;
use App\Models\AppPassword;
use App\Models\Principal;
use App\Services\Auth\AppPasswordScope;
use App\Services\Auth\AppPasswordService;
use App\Services\Auth\LoginRateLimiter;
use App\Services\Calendars\CollectionKind;
use App\Services\Calendars\UserCalendarCollectionsProvisioner;
use App\Services\Contacts\AddressBookProvisioner;
use App\Services\Meet\MeetRequestAuth;
use App\Support\WgwSettings;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet;
use Sabre\DAV\Exception as SabreDavException;
use Sabre\HTTP\Request as SabreRequest;
use Sabre\HTTP\Response as SabreResponse;
use Tests\Support\CalendarsTestFixtures;
use Tests\Support\InteractsWithAccountSecurityJmap;
use Tests\Support\InteractsWithWgwBearerTokens;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwInstallFixture;

/**
 * An app password scoped to one Team address book reaches that book and nothing
 * else (#2511), however it signs in.
 *
 * bob and dave are in Team t1, carol is in Team t2. The password under test is
 * bob's, scoped to the address book of t1.
 */
final class ScopedAppPasswordTest extends WgwDatabaseTestCase
{
    use CalendarsTestFixtures;
    use InteractsWithAccountSecurityJmap;
    use InteractsWithWgwBearerTokens;

    private ?string $sabreDataDir = null;

    protected function calendarFixtureUsersShareATeam(): bool
    {
        return false;
    }

    protected function setUp(): void
    {
        parent::setUp();
        $this->bindInstalledApp();
        $this->setUpCalendarsFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave');
        $this->putInTeam('t1', ['bob', 'dave']);
        $this->putInTeam('t2', ['carol']);
        foreach (['bob', 'carol', 'dave'] as $username) {
            app(AddressBookProvisioner::class)->ensureForPrincipal('principals/'.$username, ucfirst($username));
        }
        app(AddressBookProvisioner::class)->ensureForGroupPrincipal('principals/groups/t1', 'T1');
        app(AddressBookProvisioner::class)->ensureForGroupPrincipal('principals/groups/t2', 'T2');
        $this->seedDefaultCalendarFor('bob');
        app(UserCalendarCollectionsProvisioner::class)->ensureForGroupPrincipal('principals/groups/t1', 'T1');
        $backend = app(WgwCalendarBackendFactory::class)->make();
        $backend->createCollection(CollectionKind::TaskList, 'principals/bob', 'todo', [
            '{DAV:}displayname' => 'Todo',
            '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VTODO']),
        ]);
        $backend->createCollection(CollectionKind::Notebook, 'principals/bob', 'journal', [
            '{DAV:}displayname' => 'Journal',
            '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VJOURNAL']),
        ]);
        Mail::fake();
    }

    protected function tearDown(): void
    {
        if ($this->sabreDataDir !== null) {
            File::deleteDirectory($this->sabreDataDir);
            $this->sabreDataDir = null;
        }
        parent::tearDown();
    }

    // ---- What the scoped password sees --------------------------------------

    public function test_the_home_lists_only_the_scoped_book(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');

        $this->assertSame(['team~t1~default'], $this->homeChildren('bob', $scoped));
        // The same person without the scope still sees every book.
        $this->assertContains('default', $this->homeChildren('bob', 'secret'));
        $this->assertContains('team~t1~default', $this->homeChildren('bob', 'secret'));
    }

    public function test_cards_in_the_scoped_book_can_be_read_written_and_deleted(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $book = '/addressbooks/bob/team~t1~default/';

        $put = $this->dav('bob', $scoped, 'PUT', $book.'supplier.vcf', $this->vcard('supplier-1'), ['Content-Type' => 'text/vcard']);
        $this->assertContains($put['status'], [201, 204], $put['body']);
        $this->assertSame(200, $this->dav('bob', $scoped, 'GET', $book.'supplier.vcf')['status']);
        $this->assertNotSame(403, $this->dav('bob', $scoped, 'HEAD', $book)['status'], 'HEAD on the book is allowed');
        $this->assertSame(207, $this->dav('bob', $scoped, 'PROPFIND', $book, $this->propBody('<d:getetag/>'), ['Depth' => '1'])['status']);

        $query = '<?xml version="1.0"?><c:addressbook-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/></d:prop></c:addressbook-query>';
        $report = $this->dav('bob', $scoped, 'REPORT', $book, $query, ['Depth' => '1']);
        $this->assertSame(207, $report['status'], $report['body']);
        $this->assertStringContainsString('supplier.vcf', $report['body']);

        // A colleague who is not scoped sees the card in the Team book.
        $this->assertSame(200, $this->dav('dave', 'secret', 'GET', '/addressbooks/dave/team~t1~default/supplier.vcf')['status']);

        $this->assertSame(204, $this->dav('bob', $scoped, 'DELETE', $book.'supplier.vcf')['status']);
    }

    public function test_a_card_moves_inside_the_scoped_book(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $book = '/addressbooks/bob/team~t1~default/';
        $this->dav('bob', $scoped, 'PUT', $book.'a.vcf', $this->vcard('move-1'), ['Content-Type' => 'text/vcard']);

        $moved = $this->dav('bob', $scoped, 'MOVE', $book.'a.vcf', '', ['Destination' => 'https://dav.test'.$book.'b.vcf']);
        $this->assertContains($moved['status'], [201, 204], $moved['body']);
        $this->assertSame(200, $this->dav('bob', $scoped, 'GET', $book.'b.vcf')['status']);
    }

    // ---- What it must not reach ---------------------------------------------

    public function test_other_collections_and_services_answer_403(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');

        foreach ([
            ['PROPFIND', '/addressbooks/bob/default/'],
            ['GET', '/addressbooks/bob/default/'],
            ['PROPFIND', '/addressbooks/groups/t1/default/'],
            ['GET', '/addressbooks/dave/team~t1~default/'],
            ['PROPFIND', '/calendars/bob/'],
            ['PROPFIND', '/files/'],
            ['PROPFIND', '/principals/dave/'],
            ['PROPFIND', '/principals/'],
            ['PROPFIND', '/addressbooks/'],
        ] as [$method, $path]) {
            $this->assertSame(403, $this->dav('bob', $scoped, $method, $path, $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status'], $method.' '.$path);
        }
    }

    public function test_a_card_cannot_move_or_copy_out_of_the_book_however_the_destination_is_written(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $book = '/addressbooks/bob/team~t1~default/';
        $this->dav('bob', $scoped, 'PUT', $book.'a.vcf', $this->vcard('out-1'), ['Content-Type' => 'text/vcard']);

        foreach ([
            '/addressbooks/bob/default/a.vcf',
            'https://dav.test/addressbooks/bob/default/a.vcf',
            '/addressbooks/bob/team~t1~default/../default/a.vcf',
            '/addressbooks/bob/team%7Et1%7Edefault/%2E%2E/default/a.vcf',
            '/addressbooks/bob/team~t1~default',
            '/calendars/bob/default/a.vcf',
        ] as $destination) {
            foreach (['MOVE', 'COPY'] as $method) {
                $result = $this->dav('bob', $scoped, $method, $book.'a.vcf', '', ['Destination' => $destination]);
                $this->assertContains($result['status'], [400, 403], $method.' '.$destination.' '.$result['body']);
            }
        }
        $this->assertSame(200, $this->dav('bob', $scoped, 'GET', $book.'a.vcf')['status'], 'the card stayed');
    }

    public function test_the_book_itself_is_read_only(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $book = '/addressbooks/bob/team~t1~default/';

        $rename = '<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:"><d:set><d:prop><d:displayname>Gone</d:displayname></d:prop></d:set></d:propertyupdate>';
        $this->assertSame(403, $this->dav('bob', $scoped, 'PROPPATCH', $book, $rename)['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'DELETE', $book)['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'MKCOL', '/addressbooks/bob/new-book/')['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'MOVE', $book, '', ['Destination' => '/addressbooks/bob/renamed/'])['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'LOCK', $book.'a.vcf', '')['status']);

        $this->assertContains('team~t1~default', $this->homeChildren('bob', 'secret'));
    }

    public function test_discovery_shows_no_colleagues_or_teams(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');

        $own = $this->dav('bob', $scoped, 'PROPFIND', '/principals/bob/', $this->propBody('<d:displayname/><d:group-membership/>'), ['Depth' => '0']);
        $this->assertSame(207, $own['status'], $own['body']);
        $this->assertStringNotContainsString('principals/groups', $own['body']);
        $this->assertSame(207, $this->dav('bob', $scoped, 'PROPFIND', '/', $this->propBody('<d:current-user-principal/>'), ['Depth' => '0'])['status']);

        foreach (['expand-property', 'principal-property-search', 'principal-match', 'principal-search-property-set'] as $report) {
            $body = '<?xml version="1.0"?><d:'.$report.' xmlns:d="DAV:"/>';
            $this->assertSame(403, $this->dav('bob', $scoped, 'REPORT', '/principals/bob/', $body, ['Depth' => '0'])['status'], $report);
            $this->assertSame(403, $this->dav('bob', $scoped, 'REPORT', '/principals/', $body, ['Depth' => '0'])['status'], $report);
        }
    }

    public function test_options_answers_anywhere(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');

        foreach (['/principals/bob/', '/addressbooks/bob/', '/addressbooks/bob/team~t1~default/', '/'] as $path) {
            $this->assertSame(200, $this->dav('bob', $scoped, 'OPTIONS', $path)['status'], $path);
        }
    }

    public function test_a_contacts_only_password_reaches_carddav_only(): void
    {
        $scoped = $this->scopedPassword('bob', null);

        $this->assertContains('default', $this->homeChildren('bob', $scoped));
        $this->assertContains('team~t1~default', $this->homeChildren('bob', $scoped));
        $this->assertSame(207, $this->dav('bob', $scoped, 'PROPFIND', '/addressbooks/bob/default/', $this->propBody('<d:getetag/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'PROPFIND', '/calendars/bob/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'PROPFIND', '/files/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
    }

    public function test_a_calendar_only_password_reaches_calendars_only(): void
    {
        $password = app(AppPasswordService::class)->create('bob', 'Calendar only', new AppPasswordScope([AppPasswordScope::CALENDAR, AppPasswordScope::TASKS, AppPasswordScope::NOTES]))['password'];

        $this->assertSame(207, $this->dav('bob', $password, 'PROPFIND', '/calendars/bob/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $password, 'PROPFIND', '/addressbooks/bob/default/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
    }

    public function test_a_unscoped_app_password_and_the_account_password_sign_in_as_before(): void
    {
        $plain = app(AppPasswordService::class)->create('bob', 'Phone')['password'];

        foreach ([$plain, 'secret'] as $password) {
            $this->assertSame(207, $this->dav('bob', $password, 'PROPFIND', '/calendars/bob/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
            $this->assertContains('team~t1~default', $this->homeChildren('bob', $password));
        }
        $row = AppPassword::query()->where('name', 'Phone')->sole();
        $this->assertNull($row->apps);
        $this->assertNull($row->owner);
    }

    // ---- Calendar, Tasks and Notes are told apart by the kind of each collection ------

    public function test_each_calendar_app_reaches_only_collections_of_its_kind(): void
    {
        $cases = [
            'calendar' => [[AppPasswordScope::CALENDAR], ['default'], ['todo', 'journal']],
            'tasks' => [[AppPasswordScope::TASKS], ['todo'], ['default', 'journal']],
            'notes' => [[AppPasswordScope::NOTES], ['journal'], ['default', 'todo']],
            'tasks and notes' => [[AppPasswordScope::TASKS, AppPasswordScope::NOTES], ['todo', 'journal'], ['default']],
            'all three' => [[AppPasswordScope::CALENDAR, AppPasswordScope::TASKS, AppPasswordScope::NOTES], ['default', 'todo', 'journal'], []],
        ];
        foreach ($cases as $label => [$apps, $reached, $refused]) {
            $password = app(AppPasswordService::class)->create('bob', $label, new AppPasswordScope($apps))['password'];
            $listed = $this->calendarHomeChildren('bob', $password);
            foreach ($reached as $name) {
                $this->assertContains($name, $listed, $label.' lists '.$name);
                $this->assertSame(207, $this->dav('bob', $password, 'PROPFIND', '/calendars/bob/'.$name.'/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status'], $label.' reaches '.$name);
            }
            foreach ($refused as $name) {
                $this->assertNotContains($name, $listed, $label.' hides '.$name);
                $this->assertSame(403, $this->dav('bob', $password, 'PROPFIND', '/calendars/bob/'.$name.'/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status'], $label.' is refused '.$name);
            }
            $this->assertSame(403, $this->dav('bob', $password, 'PROPFIND', '/addressbooks/bob/default/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status'], $label.' has no Contacts');
            $this->assertSame(403, $this->dav('bob', $password, 'PROPFIND', '/files/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status'], $label.' has no Drive');
        }
    }

    public function test_scheduling_goes_with_calendar_only(): void
    {
        $calendar = app(AppPasswordService::class)->create('bob', 'Cal', new AppPasswordScope([AppPasswordScope::CALENDAR]))['password'];
        $tasks = app(AppPasswordService::class)->create('bob', 'Tasks', new AppPasswordScope([AppPasswordScope::TASKS]))['password'];

        $this->assertSame(207, $this->dav('bob', $calendar, 'PROPFIND', '/calendars/bob/inbox/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $tasks, 'PROPFIND', '/calendars/bob/inbox/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertNotContains('inbox', $this->calendarHomeChildren('bob', $tasks));
        $this->assertContains('inbox', $this->calendarHomeChildren('bob', $calendar));
    }

    public function test_an_item_cannot_move_to_a_kind_the_password_does_not_reach(): void
    {
        $password = app(AppPasswordService::class)->create('bob', 'Cal', new AppPasswordScope([AppPasswordScope::CALENDAR]))['password'];
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Test//EN\r\nBEGIN:VEVENT\r\nUID:kind-1\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:One\r\nDTSTART:20300304T100000Z\r\nDTEND:20300304T103000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $put = $this->dav('bob', $password, 'PUT', '/calendars/bob/default/one.ics', $ics, ['Content-Type' => 'text/calendar']);
        $this->assertContains($put['status'], [201, 204], $put['body']);

        foreach (['MOVE', 'COPY'] as $method) {
            $result = $this->dav('bob', $password, $method, '/calendars/bob/default/one.ics', '', ['Destination' => '/calendars/bob/todo/one.ics']);
            $this->assertContains($result['status'], [400, 403], $method.' '.$result['body']);
        }
        $this->assertSame(200, $this->dav('bob', $password, 'GET', '/calendars/bob/default/one.ics')['status']);
    }

    public function test_a_new_collection_needs_all_three_calendar_apps(): void
    {
        $one = app(AppPasswordService::class)->create('bob', 'Cal', new AppPasswordScope([AppPasswordScope::CALENDAR]))['password'];

        $this->assertSame(403, $this->dav('bob', $one, 'MKCALENDAR', '/calendars/bob/fresh/')['status']);
        $this->assertSame(403, $this->dav('bob', $one, 'MKCOL', '/calendars/bob/fresh/')['status']);
    }

    public function test_drive_is_its_own_app(): void
    {
        $drive = app(AppPasswordService::class)->create('bob', 'Drive', new AppPasswordScope([AppPasswordScope::DRIVE]))['password'];

        $this->assertNotSame(403, $this->dav('bob', $drive, 'PROPFIND', '/files/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $drive, 'PROPFIND', '/calendars/bob/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $drive, 'PROPFIND', '/addressbooks/bob/default/', $this->propBody('<d:resourcetype/>'), ['Depth' => '0'])['status']);
    }

    public function test_contacts_with_another_app_reaches_every_address_book(): void
    {
        $password = app(AppPasswordService::class)->create('bob', 'Two', new AppPasswordScope([AppPasswordScope::CONTACTS, AppPasswordScope::CALENDAR]))['password'];

        $this->assertContains('default', $this->homeChildren('bob', $password));
        $this->assertContains('team~t1~default', $this->homeChildren('bob', $password));
        $this->assertContains('default', $this->calendarHomeChildren('bob', $password));
        $this->assertNotContains('todo', $this->calendarHomeChildren('bob', $password));
    }

    // ---- Whose things: the person's own, or one Team's ---------------------------------

    public function test_the_owner_narrows_every_app(): void
    {
        $team = app(AppPasswordService::class)->create('bob', 'Team', new AppPasswordScope([AppPasswordScope::CALENDAR, AppPasswordScope::TASKS, AppPasswordScope::CONTACTS], 'group-t1'))['password'];
        $own = app(AppPasswordService::class)->create('bob', 'Own', new AppPasswordScope([AppPasswordScope::CALENDAR, AppPasswordScope::TASKS, AppPasswordScope::CONTACTS], AppPasswordScope::PERSONAL))['password'];

        $teamCalendars = $this->calendarHomeChildren('bob', $team);
        $this->assertContains('team~t1~t1', $teamCalendars);
        $this->assertContains('team~t1~tasks-t1', $teamCalendars);
        $this->assertNotContains('default', $teamCalendars);
        $this->assertNotContains('todo', $teamCalendars);
        $this->assertNotContains('inbox', $teamCalendars);
        $this->assertSame(['team~t1~default'], $this->homeChildren('bob', $team));

        $ownCalendars = $this->calendarHomeChildren('bob', $own);
        $this->assertContains('default', $ownCalendars);
        $this->assertContains('todo', $ownCalendars);
        $this->assertContains('inbox', $ownCalendars);
        $this->assertNotContains('team~t1~t1', $ownCalendars);
        $this->assertSame(['default'], $this->homeChildren('bob', $own));

        $propfind = $this->propBody('<d:resourcetype/>');
        $this->assertSame(207, $this->dav('bob', $team, 'PROPFIND', '/calendars/bob/team~t1~t1/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/calendars/bob/default/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/calendars/bob/inbox/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(207, $this->dav('bob', $own, 'PROPFIND', '/calendars/bob/default/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/calendars/bob/team~t1~t1/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/addressbooks/bob/team~t1~default/', $propfind, ['Depth' => '0'])['status']);
    }

    public function test_all_apps_limited_to_an_owner_is_held_to_that_owner(): void
    {
        $team = app(AppPasswordService::class)->create('bob', 'Team', new AppPasswordScope(null, 'group-t1'))['password'];
        $own = app(AppPasswordService::class)->create('bob', 'Own', new AppPasswordScope(null, AppPasswordScope::PERSONAL))['password'];
        $propfind = $this->propBody('<d:resourcetype/>');
        $depth0 = ['Depth' => '0'];

        $this->assertSame(['team~t1~default'], $this->homeChildren('bob', $team));
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/calendars/bob/default/', $propfind, $depth0)['status']);
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/files/users/bob', $propfind, $depth0)['status']);
        $this->assertSame(207, $this->dav('bob', $team, 'PROPFIND', '/calendars/bob/team~t1~t1/', $propfind, $depth0)['status']);

        $this->assertSame(['default'], $this->homeChildren('bob', $own));
        $this->assertSame(207, $this->dav('bob', $own, 'PROPFIND', '/calendars/bob/default/', $propfind, $depth0)['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/calendars/bob/team~t1~t1/', $propfind, $depth0)['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/files/groups/t1/', $propfind, $depth0)['status']);
    }

    public function test_an_item_cannot_move_between_owners(): void
    {
        $own = app(AppPasswordService::class)->create('bob', 'Own', new AppPasswordScope([AppPasswordScope::CALENDAR], AppPasswordScope::PERSONAL))['password'];
        $ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//WGW//Test//EN\r\nBEGIN:VEVENT\r\nUID:owner-1\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:One\r\nDTSTART:20300304T100000Z\r\nDTEND:20300304T103000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        $this->dav('bob', $own, 'PUT', '/calendars/bob/default/one.ics', $ics, ['Content-Type' => 'text/calendar']);

        foreach (['MOVE', 'COPY'] as $method) {
            $result = $this->dav('bob', $own, $method, '/calendars/bob/default/one.ics', '', ['Destination' => '/calendars/bob/team~t1~t1/one.ics']);
            $this->assertContains($result['status'], [400, 403], $method.' '.$result['body']);
        }
    }

    public function test_drive_follows_the_owner(): void
    {
        $team = app(AppPasswordService::class)->create('bob', 'Team', new AppPasswordScope([AppPasswordScope::DRIVE], 'group-t1'))['password'];
        $own = app(AppPasswordService::class)->create('bob', 'Own', new AppPasswordScope([AppPasswordScope::DRIVE], AppPasswordScope::PERSONAL))['password'];
        $propfind = $this->propBody('<d:resourcetype/>');

        $this->assertNotSame(403, $this->dav('bob', $team, 'PROPFIND', '/files/groups/t1/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/files/users/bob/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $team, 'PROPFIND', '/files/groups/t2/', $propfind, ['Depth' => '0'])['status']);
        $this->assertNotSame(403, $this->dav('bob', $own, 'PROPFIND', '/files/users/bob/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/files/groups/t1/', $propfind, ['Depth' => '0'])['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'PROPFIND', '/files/users/dave/', $propfind, ['Depth' => '0'])['status']);
    }

    public function test_contacts_alone_with_an_owner_keeps_the_books_read_only(): void
    {
        $own = app(AppPasswordService::class)->create('bob', 'Own', new AppPasswordScope([AppPasswordScope::CONTACTS], AppPasswordScope::PERSONAL))['password'];

        $this->assertSame(403, $this->dav('bob', $own, 'DELETE', '/addressbooks/bob/default/')['status']);
        $this->assertSame(403, $this->dav('bob', $own, 'MKCOL', '/addressbooks/bob/new/')['status']);
        $put = $this->dav('bob', $own, 'PUT', '/addressbooks/bob/default/own.vcf', $this->vcard('own-1'), ['Content-Type' => 'text/vcard']);
        $this->assertContains($put['status'], [201, 204], $put['body']);
    }

    // ---- Who still reaches the book -----------------------------------------

    public function test_leaving_the_team_empties_the_home_for_that_password(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $this->assertSame(['team~t1~default'], $this->homeChildren('bob', $scoped));

        DB::connection('wgw')->table('groupmembers')
            ->where('member_id', Principal::forUsername('bob')?->id)
            ->delete();

        $this->assertSame([], $this->homeChildren('bob', $scoped));
        $this->assertSame(403, $this->dav('bob', $scoped, 'PUT', '/addressbooks/bob/team~t1~default/late.vcf', $this->vcard('late-1'), ['Content-Type' => 'text/vcard'])['status']);
        $this->assertSame(403, $this->dav('bob', $scoped, 'GET', '/addressbooks/bob/default/')['status']);
    }

    public function test_a_renamed_team_book_still_works_for_a_team_scope(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $id = $this->bookId('principals/groups/t1');

        DB::connection('wgw')->table('addressbooks')->where('id', $id)->update(['uri' => 'contacts']);

        $this->assertSame(['team~t1~contacts'], $this->homeChildren('bob', $scoped));
        $put = $this->dav('bob', $scoped, 'PUT', '/addressbooks/bob/team~t1~contacts/x.vcf', $this->vcard('rename-1'), ['Content-Type' => 'text/vcard']);
        $this->assertContains($put['status'], [201, 204], $put['body']);
    }

    // ---- Creating one --------------------------------------------------------

    public function test_a_scope_must_be_valid_and_reachable(): void
    {
        $service = app(AppPasswordService::class);

        foreach ([
            new AppPasswordScope(['telepathy']),
            new AppPasswordScope([]),
            new AppPasswordScope([AppPasswordScope::CONTACTS], 'group-t2'),
            new AppPasswordScope([AppPasswordScope::CONTACTS], 'group-nope'),
            new AppPasswordScope(null, 'nonsense'),
            new AppPasswordScope(null, 'carol'),
        ] as $scope) {
            try {
                $service->create('bob', 'Bad', $scope);
                $this->fail('Expected the scope to be refused: '.implode(',', (array) $scope->apps).' '.$scope->owner);
            } catch (ApiHttpException $e) {
                $this->assertSame(422, $e->getStatusCode());
            }
        }
        $this->assertSame(0, AppPassword::query()->count());

        $service->create('bob', 'Own', new AppPasswordScope([AppPasswordScope::CONTACTS], AppPasswordScope::PERSONAL));
        $service->create('bob', 'Team', new AppPasswordScope(null, 'group-t1'));
        $this->assertSame(2, AppPassword::query()->count());
        $this->assertSame('group-t1', AppPassword::query()->where('name', 'Team')->sole()->owner);
        $this->assertNull(AppPassword::query()->where('name', 'Team')->sole()->apps);
    }

    // ---- AppPassword over JMAP (#3229) ----------------------------------------

    public function test_jmap_creates_and_lists_a_scoped_password(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $created = $this->createAppPasswordOverJmap($token, [
            'name' => 'Apple Contacts: T1',
            'currentPassword' => 'secret',
            'scope' => ['apps' => ['contacts'], 'owner' => 'group-t1'],
        ]);
        $this->assertSame(['apps' => ['contacts'], 'owner' => 'group-t1', 'ownerName' => 'T1'], $created['scope']);
        $this->assertTrue($created['available']);

        $this->assertSame(['team~t1~default'], $this->homeChildren('bob', (string) $created['password']));

        $listed = $this->securityList($token, 'AppPassword');
        $this->assertSame('group-t1', $listed[0]['scope']['owner']);
        $this->assertTrue($listed[0]['available']);

        // An unscoped password still reads as everything.
        $phone = $this->createAppPasswordOverJmap($token, ['name' => 'Phone', 'currentPassword' => 'secret']);
        $this->assertNull($phone['scope']['apps']);
        $this->assertNull($phone['scope']['owner']);

        $before = $this->securityCall($token, 'AppPassword/get', ['accountId' => 'bob', 'ids' => null])['state'];
        DB::connection('wgw')->table('groupmembers')->where('member_id', Principal::forUsername('bob')?->id)->delete();
        $byName = collect($this->securityList($token, 'AppPassword'))->keyBy('name');
        $this->assertFalse($byName['Apple Contacts: T1']['available']);
        $this->assertTrue($byName['Phone']['available']);
        // Leaving the Team is a change of the scoped password, so the state moves.
        $changes = $this->securityCall($token, 'AppPassword/changes', ['accountId' => 'bob', 'sinceState' => $before]);
        $this->assertSame([$created['id']], $changes['updated']);
    }

    public function test_jmap_keeps_asking_for_the_current_password_and_refuses_bad_scopes(): void
    {
        $token = $this->issueBearerTokenFor('bob');
        $scope = ['apps' => ['contacts'], 'owner' => 'group-t1'];

        $this->assertSame('invalidProperties', $this->refusedAppPasswordOverJmap($token, ['name' => 'X', 'scope' => $scope])['type']);
        $this->assertSame('forbidden', $this->refusedAppPasswordOverJmap($token, ['name' => 'X', 'currentPassword' => 'wrong', 'scope' => $scope])['type']);
        foreach ([
            ['owner' => 'nonsense'],
            ['apps' => ['contacts'], 'owner' => 'group-t2'],
        ] as $bad) {
            $refused = $this->refusedAppPasswordOverJmap($token, ['name' => 'X', 'currentPassword' => 'secret', 'scope' => $bad]);
            $this->assertSame(['invalidProperties', 'app_password_scope_invalid', ['scope']], [$refused['type'], $refused['code'], $refused['properties']]);
        }
        foreach ([['apps' => ['telepathy']], ['apps' => []], ['apps' => ['contacts', 'contacts']], ['other' => 1], 'all'] as $bad) {
            $refused = $this->refusedAppPasswordOverJmap($token, ['name' => 'X', 'currentPassword' => 'secret', 'scope' => $bad]);
            $this->assertSame(['invalidProperties', ['scope']], [$refused['type'], $refused['properties']]);
        }

        $this->assertSame(0, AppPassword::query()->count());
    }

    // ---- Other ways in --------------------------------------------------------

    public function test_the_scope_holds_while_the_protocol_sign_in_limit_is_reached(): void
    {
        $this->useRealThrottle();
        $scoped = $this->scopedPassword('bob', 't1');
        for ($attempt = 0; $attempt < LoginRateLimiter::PROTOCOL_USER_IP_LIMIT; $attempt++) {
            $this->davHttp('bob', 'wrong-password', '/addressbooks/bob/')->assertStatus(401);
        }
        $this->davHttp('bob', 'secret', '/addressbooks/bob/')->assertStatus(429);

        $home = $this->davHttp('bob', $scoped, '/addressbooks/bob/', 'PROPFIND', '1');
        $home->assertStatus(207);
        $this->assertStringContainsString('team~t1~default', (string) $home->getContent());
        $this->assertStringNotContainsString('/addressbooks/bob/default/', (string) $home->getContent());
        $this->davHttp('bob', $scoped, '/calendars/bob/')->assertStatus(403);
        $this->davHttp('bob', $scoped, '/addressbooks/bob/default/')->assertStatus(403);
    }

    public function test_meet_basic_takes_only_a_password_with_no_limit_on_apps_or_owner(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');
        $someApps = app(AppPasswordService::class)->create('bob', 'Some', new AppPasswordScope([AppPasswordScope::CONTACTS, AppPasswordScope::DRIVE]))['password'];
        $everything = app(AppPasswordService::class)->create('bob', 'Everything')['password'];
        $teamEverything = app(AppPasswordService::class)->create('bob', 'Team', new AppPasswordScope(null, 'group-t1'))['password'];

        $this->assertNull($this->meet('bob', $scoped));
        $this->assertNull($this->meet('bob', $someApps));
        $this->assertSame('bob', $this->meet('bob', $everything));
        $this->assertNull($this->meet('bob', $teamEverything));
    }

    public function test_a_scoped_password_does_not_sign_in_to_the_rest_api(): void
    {
        $scoped = $this->scopedPassword('bob', 't1');

        $response = $this->call('POST', '/api/v1/jmap', server: [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode('bob:'.$scoped),
            'CONTENT_TYPE' => 'application/json',
        ], content: (string) json_encode(['using' => ['urn:ietf:params:jmap:core', 'urn:wgw:jmap:account-security'], 'methodCalls' => [['AppPassword/get', ['accountId' => 'bob'], 'a']]]));
        $this->assertContains($response->getStatusCode(), [401, 403]);
    }

    // ---- Helpers ---------------------------------------------------------------

    private function scopedPassword(string $username, ?string $slug): string
    {
        $owner = $slug === null ? null : 'group-'.$slug;

        return app(AppPasswordService::class)->create(
            $username,
            'Apple Contacts',
            new AppPasswordScope([AppPasswordScope::CONTACTS], $owner),
        )['password'];
    }

    private function bookId(string $principalUri): string
    {
        return (string) DB::connection('wgw')->table('addressbooks')->where('principaluri', $principalUri)->value('id');
    }

    private function putInTeam(string $slug, array $usernames): void
    {
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $uri = 'principals/groups/'.$slug;
        $team = Principal::query()->where('uri', $uri)->first() ?? $this->seedWgwGroup($uri, strtoupper($slug));
        foreach ($usernames as $username) {
            $member = Principal::forUsername($username);
            $this->assertNotNull($member);
            $this->addPrincipalToGroup($team, $member);
        }
    }

    /**
     * @return list<string>
     */
    private function homeChildren(string $username, string $password): array
    {
        $home = '/addressbooks/'.$username.'/';
        $result = $this->dav($username, $password, 'PROPFIND', $home, $this->propBody('<d:resourcetype/>'), ['Depth' => '1']);
        $this->assertSame(207, $result['status'], $result['body']);
        preg_match_all('#<d:href>'.preg_quote($home, '#').'([^/<]+)/</d:href>#', $result['body'], $matches);

        return array_map('rawurldecode', $matches[1]);
    }

    /**
     * @return list<string>
     */
    private function calendarHomeChildren(string $username, string $password): array
    {
        $home = '/calendars/'.$username.'/';
        $result = $this->dav($username, $password, 'PROPFIND', $home, $this->propBody('<d:resourcetype/>'), ['Depth' => '1']);
        $this->assertSame(207, $result['status'], $result['body']);
        preg_match_all('#<d:href>'.preg_quote($home, '#').'([^/<]+)/</d:href>#', $result['body'], $matches);

        return array_map('rawurldecode', $matches[1]);
    }

    private function propBody(string $props): string
    {
        return '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop>'.$props.'</d:prop></d:propfind>';
    }

    private function vcard(string $uid): string
    {
        return "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:{$uid}\r\nFN:Test {$uid}\r\nN:{$uid};Test;;;\r\nEND:VCARD\r\n";
    }

    /**
     * @param  array<string, string>  $headers
     * @return array{status: int, body: string}
     */
    private function dav(string $username, string $password, string $method, string $path, string $body = '', array $headers = []): array
    {
        if ($this->sabreDataDir === null) {
            $this->sabreDataDir = sys_get_temp_dir().'/wgw-sabre-scoped-'.uniqid('', true);
            mkdir($this->sabreDataDir, 0775, true);
            config(['wgw.data_dir' => $this->sabreDataDir]);
        }
        $auth = 'Basic '.base64_encode($username.':'.$password);
        $_SERVER['HTTP_AUTHORIZATION'] = $auth;
        $this->app->forgetScopedInstances();

        $server = app(SabreServerFactory::class)->create();
        $request = new SabreRequest($method, $path, ['Authorization' => $auth] + $headers + ['Content-Type' => 'application/xml'], $body);
        $request->setBaseUrl('/');
        $response = new SabreResponse;
        $server->httpRequest = $request;
        $server->httpResponse = $response;
        try {
            $server->invokeMethod($request, $response, false);
        } catch (SabreDavException $e) {
            return ['status' => $e->getHTTPCode(), 'body' => $e->getMessage()];
        }

        return ['status' => $response->getStatus(), 'body' => (string) $response->getBodyAsString()];
    }

    /**
     * An installed app, so the real HTTP route answers (as in AppPasswordTest). Done
     * before anything is seeded, because it rebinds the database connection.
     */
    private function bindInstalledApp(): void
    {
        $installRoot = sys_get_temp_dir().'/wgw-scoped-passwords-'.uniqid('', true);
        mkdir($installRoot, 0775, true);
        file_put_contents($installRoot.'/index.php', "<?php\n");
        $dataDir = $installRoot.'/wgw-content';
        mkdir($dataDir.'/files/users', 0775, true);
        mkdir($dataDir.'/files/groups', 0775, true);
        WgwInstallFixture::bindInstallRoot($installRoot, $dataDir);
        WgwInstallFixture::markInstalled($installRoot, $dataDir, 'installer-admin');
        config(['wgw.install_root' => $installRoot, 'wgw.data_dir' => $dataDir]);
        WgwInstallFixture::forgetInstallBindings();
        WgwInstallFixture::purgeDatabaseConnection();
        $this->setAppSetting(WgwSettings::BROWSER_PLUGIN, false);
        unset($_COOKIE['sabre_ui_auth']);
    }

    /**
     * The protocol sign-in limit on, as in AppPasswordTest.
     */
    private function useRealThrottle(): void
    {
        $this->app['env'] = 'production';
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
    }

    private function davHttp(string $username, string $password, string $path, string $method = 'PROPFIND', string $depth = '0'): TestResponse
    {
        return $this->call($method, $path, [], [], [], [
            'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            'HTTP_DEPTH' => $depth,
            'REMOTE_ADDR' => '203.0.113.9',
        ]);
    }

    private function meet(string $username, string $password): ?string
    {
        return app(MeetRequestAuth::class)->tryAuthenticatedUsername(
            Request::create('/api/v1/rooms/x/configuration', 'GET', server: [
                'REMOTE_ADDR' => '203.0.113.9',
                'HTTP_AUTHORIZATION' => 'Basic '.base64_encode($username.':'.$password),
            ]),
            'SabreDAV',
        );
    }
}
