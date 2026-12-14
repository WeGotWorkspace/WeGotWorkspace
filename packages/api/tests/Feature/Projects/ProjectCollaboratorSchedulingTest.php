<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Models\CalendarInstance;
use App\Models\Principal;
use App\Services\Auth\AuthTokenService;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapCapabilities;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\MailDeliveryTransportResolver;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Settings\SettingKeys;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Sabre\CalDAV\Xml\Property\SupportedCalendarComponentSet;
use Tests\Support\CollectionMetadataStateAssertions;
use Tests\Support\FederationHostFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk C: iTIP inside a Project. On the Project's calendar a collaborator and a
 * member of the Project's Team schedule each other as within a Team: the invite lands in the
 * scheduling inbox, not in an email. The same pair on a calendar outside the Project shares
 * no Team, so it stays an external address (Task #1923).
 *
 * World ({@see ProjectsWorld}): bob is team admin of t1, dave a member of t1. The federated
 * collaborator is in their own Team t2 only.
 *
 * @internal
 */
final class ProjectCollaboratorSchedulingTest extends WgwDatabaseTestCase
{
    use CollectionMetadataStateAssertions;
    use FederationHostFixtures;
    use ProjectsWorld;

    private const ADDRESS = 'ann@partner.test';

    private string $federated;

    /** @var array<string, mixed> */
    private array $project;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        $this->setUpDavServer();
        $this->federated = $this->federatedPerson($this->approvedPartner(), teams: ['t2'])->username;
        // Production federated principals have a null email, so a DAV mailto never resolves to them today;
        // the address makes the guard's Project branch reachable and pins its behaviour once one resolves.
        Principal::query()->where('uri', 'principals/'.$this->federated)->update(['email' => self::ADDRESS]);
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->postJson('/api/v1/projects/'.$this->project['id'].'/collaborators', ['username' => $this->federated])->assertCreated();
        Mail::fake();
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'calendar@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
        ]);
        $this->app->instance(MailDeliveryTransportResolver::class, new MailDeliveryTransportResolver(
            phpMailProbe: static fn (): bool => true,
            sendmailProbe: static fn (): bool => true,
        ));
    }

    protected function tearDown(): void
    {
        unset($_SERVER['HTTP_AUTHORIZATION']);
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_collaborator_invites_a_team_member_locally_on_the_project_calendar(): void
    {
        $this->invite($this->federated, self::ADDRESS, $this->projectCalendarId(), 'dave');

        $this->assertCount(1, $this->inboxRows('dave'), 'the Team member receives the REQUEST in their inbox');
        $this->assertSame([], $this->imipRecipients('REQUEST'));
    }

    public function test_a_team_member_invites_the_collaborator_locally_on_the_project_calendar(): void
    {
        $this->invite('dave', 'dave@example.org', $this->projectCalendarId(), $this->federated);

        $this->assertCount(1, $this->inboxRows($this->federated));
        $this->assertSame([], $this->imipRecipients('REQUEST'));
    }

    public function test_the_same_pair_outside_the_project_stays_external(): void
    {
        $this->app->make(WgwCalendarBackendFactory::class)->make()->createCollection(
            CollectionKind::EventCalendar,
            'principals/'.$this->federated,
            'default',
            ['{DAV:}displayname' => 'Calendar', '{urn:ietf:params:xml:ns:caldav}supported-calendar-component-set' => new SupportedCalendarComponentSet(['VEVENT'])],
        );
        $this->invite($this->federated, self::ADDRESS, 'default', 'dave@example.org');

        $this->assertSame([], $this->inboxRows('dave'), 'outside the Project they share no Team');
        $this->assertSame(['dave@example.org'], $this->imipRecipients('REQUEST'));
    }

    public function test_a_caldav_invite_from_a_team_member_reaches_the_collaborator_locally_on_the_project_calendar(): void
    {
        $put = $this->davRequest('dave', 'PUT', '/calendars/dave/team~t1~'.$this->projectCalendarId().'/kickoff.ics', $this->inviteIcs('kickoff'), ['Content-Type' => 'text/calendar']);
        $this->assertContains($put['status'], [201, 204], $put['body']);

        $this->assertCount(1, $this->inboxRows($this->federated));
        $this->assertSame([], $this->imipRecipients('REQUEST'));
    }

    public function test_a_caldav_invite_outside_the_project_reaches_the_collaborator_by_email(): void
    {
        $created = $this->as('dave')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => [['Calendar/set', ['accountId' => 'dave', 'create' => ['own' => ['name' => 'Mine']]], 'c0']],
        ])->assertOk();
        $own = (string) CalendarInstance::query()->where('principaluri', 'principals/dave')
            ->whereHas('calendar', static fn ($query) => $query->ofKind(CollectionKind::EventCalendar))->value('uri');
        $this->assertNotSame('', $own, (string) $created->getContent());
        $put = $this->davRequest('dave', 'PUT', '/calendars/dave/'.$own.'/elsewhere.ics', $this->inviteIcs('elsewhere'), ['Content-Type' => 'text/calendar']);
        $this->assertContains($put['status'], [201, 204], $put['body']);

        $this->assertSame([], $this->inboxRows($this->federated));
        $this->assertSame([self::ADDRESS], $this->imipRecipients('REQUEST'));
    }

    private function inviteIcs(string $uid): string
    {
        return implode("\r\n", [
            'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//wgw//test//EN', 'BEGIN:VEVENT',
            'UID:'.$uid, 'DTSTAMP:20300101T000000Z', 'DTSTART:20300304T100000Z', 'DTEND:20300304T110000Z',
            'SUMMARY:Kick-off', 'ORGANIZER:mailto:dave@example.org',
            'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:'.self::ADDRESS,
            'END:VEVENT', 'END:VCALENDAR', '',
        ]);
    }

    private function projectCalendarId(): string
    {
        /** @var array<string, string> $resources */
        $resources = $this->project['resources'];

        return $resources['calendarId'];
    }

    private function invite(string $organizer, string $organizerAddress, string $calendarId, string $attendee): void
    {
        $created = $this->as($organizer)->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::CALENDARS],
            'methodCalls' => [['CalendarEvent/set', ['accountId' => $organizer, 'create' => ['inv' => [
                'calendarIds' => [$calendarId => true],
                'title' => 'Kick-off',
                'start' => '2030-03-04T10:00:00Z',
                'end' => '2030-03-04T11:00:00Z',
                'participants' => [
                    'org' => ['@type' => 'Participant', 'email' => $organizerAddress, 'roles' => ['owner']],
                    'att' => [
                        '@type' => 'Participant',
                        'email' => $attendee,
                        'roles' => ['attendee'],
                        'expectReply' => true,
                        'participationStatus' => 'needs-action',
                    ],
                ],
            ]]], 'c0']],
        ])->assertOk();
        $this->assertIsString($created->json('methodResponses.0.1.created.inv.id'), (string) $created->getContent());
    }

    /** @return list<string> */
    private function inboxRows(string $username): array
    {
        return DB::connection('wgw')->table('schedulingobjects')
            ->where('principaluri', 'principals/'.$username)
            ->pluck('uri')
            ->map(static fn (mixed $uri): string => (string) $uri)
            ->values()
            ->all();
    }

    /** @return list<string> */
    private function imipRecipients(string $method): array
    {
        $recipients = [];
        foreach (Mail::sent(OutboundMessageMail::class) as $mail) {
            if ($mail->outbound->calendarMethod === $method) {
                foreach ($mail->outbound->to as $to) {
                    $recipients[] = strtolower(is_array($to) ? (string) ($to['address'] ?? '') : (string) $to);
                }
            }
        }
        sort($recipients);

        return $recipients;
    }

    private function as(string $username): static
    {
        return $this->withBearer((string) $this->app->make(AuthTokenService::class)->issueForUsername($username)['access_token']);
    }
}
