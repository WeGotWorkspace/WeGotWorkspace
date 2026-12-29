<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Events\ProjectCollaboratorRemoved;
use App\Models\GuestIdentity;
use App\Models\GuestSignInLink;
use App\Models\ProjectCollaborator;
use App\Models\ProjectMarker;
use App\Models\User;
use App\Services\Guest\GuestSignInLinks;
use App\Services\MailDelivery\MailDeliveryConfig;
use App\Services\MailDelivery\MailDeliveryService;
use App\Services\MailDelivery\OutboundMessage;
use App\Services\MailDelivery\OutboundMessageMail;
use App\Services\Projects\ProjectCollaborators;
use App\Services\Settings\SettingKeys;
use App\Services\Teams\TeamColleagues;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\Mailer\Exception\TransportException;
use Tests\Support\AdminOverJmap;
use Tests\Support\FederationHostFixtures;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2841 chunk A: a team admin adds outsiders to one Project, lists and removes them.
 * No access check reads the grant yet (chunk B); these tests cover the grant itself.
 *
 * World: {@see ProjectsWorld}. bob is team admin of T1, dave a plain member of T1, carol team
 * admin of T2, alice organization admin in no Team.
 */
final class ProjectCollaboratorsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use FederationHostFixtures;
    use GuestTestFixtures;
    use ProjectsWorld;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpFederationHost();
        config(['app.url' => 'https://wgw.example.test']);
        $this->setAppSettings([
            SettingKeys::MAIL_DELIVERY_FROM => 'ops@example.test',
            SettingKeys::MAIL_DELIVERY_TRANSPORT => MailDeliveryConfig::TRANSPORT_PHP,
        ]);
        Mail::fake();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_a_team_admin_adds_a_guest_by_email_and_the_guest_gets_a_sign_in_link(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');

        $response = $this->addCollaborator('bob', $project['id'], ['email' => 'Gina@Outside.example', 'displayName' => 'Gina']);

        $response->assertCreated()
            ->assertJsonPath('collaborator.origin', 'guest')
            ->assertJsonPath('collaborator.displayName', 'Gina')
            ->assertJsonPath('collaborator.addedBy', 'bob')
            ->assertJsonPath('invitationMailed', true);
        $guest = GuestIdentity::query()->where('email_normalized', 'gina@outside.example')->firstOrFail();
        $this->assertSame($guest->username, $response->json('collaborator.username'));
        $this->assertTrue(ProjectCollaborator::query()->where('project_id', $project['id'])->where('username', $guest->username)->exists());

        $sent = '';
        Mail::assertSent(OutboundMessageMail::class, function (OutboundMessageMail $mail) use (&$sent): bool {
            $sent = $mail->outbound->textBody;

            return $mail->outbound->to === ['gina@outside.example'];
        });
        $this->assertStringContainsString('Launch', $sent);
        $this->assertMatchesRegularExpression('~https://wgw\.example\.test/guest/sign-in#token=[0-9a-f]{64}~', $sent);
    }

    public function test_me_tells_a_guest_with_a_project_that_they_collaborate(): void
    {
        $guest = $this->seedGuest('gina@outside.example', 'Gina Outside');
        $project = $this->createProject('bob', 't1', 'Launch');
        $token = $this->guestBearerToken($guest);

        $this->withBearer($token)->getJson('/api/v1/me')
            ->assertOk()->assertJsonPath('projectCollaborator', false);
        $this->flushHeaders();

        $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])->assertCreated();
        $this->flushHeaders();
        $this->withBearer($token)->getJson('/api/v1/me')
            ->assertOk()->assertJsonPath('projectCollaborator', true);
    }

    public function test_an_existing_guest_keeps_their_identity_and_display_name(): void
    {
        $guest = $this->seedGuest('gina@outside.example', 'Gina Outside');
        $project = $this->createProject('bob', 't1', 'Launch');

        $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example', 'displayName' => 'Someone else'])
            ->assertCreated()
            ->assertJsonPath('collaborator.username', $guest->username)
            ->assertJsonPath('collaborator.displayName', 'Gina Outside');
        $this->assertSame(1, GuestIdentity::query()->count());
    }

    public function test_a_team_admin_adds_an_existing_guest_or_federated_user_by_username(): void
    {
        $guest = $this->seedGuest();
        $federated = $this->federatedPerson($this->approvedPartner());
        $project = $this->createProject('bob', 't1', 'Launch');

        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])
            ->assertCreated()->assertJsonPath('collaborator.origin', 'guest');
        $this->addCollaborator('bob', $project['id'], ['username' => strtoupper($federated->username)])
            ->assertCreated()
            ->assertJsonPath('collaborator.origin', 'federated')
            ->assertJsonPath('collaborator.username', $federated->username)
            ->assertJsonPath('invitationMailed', false);

        $list = $this->asUser('bob')->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertOk();
        $this->assertEqualsCanonicalizing([$guest->username, $federated->username], array_column($list->json('list'), 'username'));
    }

    public function test_a_local_user_is_refused_by_username_and_by_email(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');

        foreach ([['username' => 'erin'], ['email' => 'ERIN@example.org'], ['username' => 'dave']] as $payload) {
            $this->addCollaborator('bob', $project['id'], $payload)
                ->assertStatus(409)
                ->assertJsonPath('code', 'local_user')
                ->assertJsonPath('error', fn (string $message): bool => str_contains($message, 'Team'));
        }
        $this->assertSame(0, ProjectCollaborator::query()->count());
        $this->assertSame(0, GuestIdentity::query()->count());
        Mail::assertNothingSent();
    }

    public function test_an_unknown_username_and_a_bad_payload_are_refused(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');

        $this->addCollaborator('bob', $project['id'], ['username' => 'gst-aaaaaaaaaaaaaaaa'])->assertNotFound();
        $this->addCollaborator('bob', $project['id'], ['email' => 'not-an-address'])->assertStatus(400);
        $this->addCollaborator('bob', $project['id'], [])->assertStatus(400);
        $this->addCollaborator('bob', $project['id'], ['email' => 'a@b.example', 'username' => 'x'])->assertStatus(400);
    }

    public function test_adding_twice_is_a_conflict_and_a_federated_team_member_is_refused(): void
    {
        $partner = $this->approvedPartner();
        $member = $this->federatedPerson($partner, 'mia', 'sub-mia', ['t1']);
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])->assertCreated();

        $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])
            ->assertStatus(409)->assertJsonPath('code', 'already_collaborator');
        $this->addCollaborator('bob', $project['id'], ['username' => $member->username])
            ->assertStatus(409)->assertJsonPath('code', 'already_member');
    }

    public function test_only_a_team_admin_of_the_projects_team_adds_or_removes(): void
    {
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');

        $this->addCollaborator('dave', $project['id'], ['username' => $guest->username])
            ->assertForbidden()->assertJsonPath('code', 'team_admin_only');
        // Outside the Team, an organization admin included: like an unknown Project.
        $this->addCollaborator('carol', $project['id'], ['username' => $guest->username])->assertNotFound();
        $this->addCollaborator('alice', $project['id'], ['username' => $guest->username])->assertNotFound();

        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();
        $this->asUser('dave')->deleteJson($this->collaboratorUrl($project['id'], $guest->username))
            ->assertForbidden()->assertJsonPath('code', 'team_admin_only');
        $this->asUser('carol')->deleteJson($this->collaboratorUrl($project['id'], $guest->username))->assertNotFound();
        $this->assertTrue(ProjectCollaborator::query()->where('username', $guest->username)->exists());
    }

    public function test_members_list_and_outsiders_get_not_found(): void
    {
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();

        $this->asUser('dave')->getJson('/api/v1/projects/'.$project['id'].'/collaborators')
            ->assertOk()
            ->assertJsonPath('list.0.username', $guest->username)
            ->assertJsonPath('list.0.displayName', 'Gina Outside');
        $this->asUser('carol')->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertNotFound();
        $this->asUser('alice')->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertNotFound();
    }

    public function test_a_guest_is_invited_until_they_first_sign_in_and_only_team_admins_see_the_address(): void
    {
        $guest = $this->seedGuest();
        $federated = $this->federatedPerson($this->approvedPartner());
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();
        $this->addCollaborator('bob', $project['id'], ['username' => $federated->username])->assertCreated();

        $rows = fn (string $viewer): array => collect($this->asUser($viewer)
            ->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertOk()->json('list'))
            ->keyBy('username')->all();

        $admin = $rows('bob');
        $this->assertSame('invited', $admin[$guest->username]['status']);
        $this->assertSame('gina@outside.example', $admin[$guest->username]['email']);
        // Someone from another workspace signs in there: they are in as soon as they are added.
        $this->assertSame('accepted', $admin[$federated->username]['status']);
        $this->assertNull($admin[$federated->username]['email']);
        $this->assertNull($rows('dave')[$guest->username]['email']);

        $this->signInGuest($guest)->assertOk();
        $this->assertSame('accepted', $rows('bob')[$guest->username]['status']);
    }

    public function test_removing_a_collaborator_deletes_the_grant_and_announces_it(): void
    {
        Event::fake([ProjectCollaboratorRemoved::class]);
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();

        $this->asUser('bob')->deleteJson($this->collaboratorUrl($project['id'], $guest->username))->assertNoContent();

        $this->assertFalse(ProjectCollaborator::query()->where('username', $guest->username)->exists());
        Event::assertDispatched(
            ProjectCollaboratorRemoved::class,
            fn (ProjectCollaboratorRemoved $event): bool => $event->projectId === $project['id'] && $event->username === $guest->username,
        );
        $this->asUser('bob')->deleteJson($this->collaboratorUrl($project['id'], $guest->username))->assertNotFound();
    }

    public function test_adding_and_removing_move_the_teams_project_marker(): void
    {
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $before = $this->marker('t1');

        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();
        $afterAdd = $this->marker('t1');
        $this->asUser('bob')->deleteJson($this->collaboratorUrl($project['id'], $guest->username))->assertNoContent();

        $this->assertGreaterThan($before, $afterAdd);
        $this->assertGreaterThan($afterAdd, $this->marker('t1'));
    }

    public function test_archiving_removes_the_collaborators_and_an_archived_project_takes_none(): void
    {
        Event::fake([ProjectCollaboratorRemoved::class]);
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();

        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/archive')->assertOk();

        $this->assertSame(0, ProjectCollaborator::query()->count());
        Event::assertDispatched(ProjectCollaboratorRemoved::class);
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])
            ->assertStatus(409)->assertJsonPath('code', 'archived');

        // Unarchive brings nobody back.
        $this->asUser('bob')->postJson('/api/v1/projects/'.$project['id'].'/unarchive')->assertOk();
        $this->assertFalse(ProjectCollaborator::query()->where('project_id', $project['id'])->exists());
    }

    public function test_deleting_the_account_removes_its_collaborator_grants(): void
    {
        Event::fake([ProjectCollaboratorRemoved::class]);
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();
        $marker = $this->marker('t1');

        $this->assertAdminSetOk($this->adminDestroyUser($this->orgAdminToken(), 'alice', $guest->username));

        $this->assertFalse(ProjectCollaborator::query()->where('username', $guest->username)->exists());
        $this->asUser('bob')->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertOk()->assertJsonPath('list', []);
        $this->assertGreaterThan($marker, $this->marker('t1'));
        Event::assertDispatched(
            ProjectCollaboratorRemoved::class,
            fn (ProjectCollaboratorRemoved $event): bool => $event->projectId === $project['id'] && $event->username === $guest->username,
        );
    }

    public function test_a_failed_invite_mail_leaves_the_guests_earlier_link_working(): void
    {
        $guest = $this->seedGuest('gina@outside.example', 'Gina Outside');
        $earlier = $this->app->make(GuestSignInLinks::class)->issue($guest->username);
        $project = $this->createProject('bob', 't1', 'Launch');
        // The transport fails: the delivery service turns that into a result that is not accepted.
        Mail::swap(new class
        {
            /** @param  array<int, mixed>  $arguments */
            public function __call(string $method, array $arguments): mixed
            {
                return null;
            }

            public function mailer(?string $name = null): object
            {
                return new class
                {
                    public function send(mixed $mail): never
                    {
                        throw new TransportException('Connection refused');
                    }
                };
            }
        });

        $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])->assertCreated();

        $this->assertSame(1, GuestSignInLink::query()->where('username', $guest->username)->count());
        $this->flushHeaders()->postJson('/api/v1/auth/guest-sessions', ['token' => $earlier])->assertOk();
    }

    public function test_overlapping_accepted_link_mails_leave_one_working_link(): void
    {
        $guest = $this->seedGuest('gina@outside.example', 'Gina Outside');
        $links = $this->app->make(GuestSignInLinks::class);
        $config = $this->app->make(MailDeliveryService::class)->loadConfig();
        $mail = static fn (string $token): OutboundMessage => new OutboundMessage(
            from: 'ops@example.test',
            to: ['gina@outside.example'],
            subject: 'Link',
            textBody: $token,
        );
        $inner = '';
        $outer = '';

        $links->mailNewLink($guest->username, $config, function (string $token) use ($links, $config, $mail, $guest, &$inner, &$outer): OutboundMessage {
            $outer = $token;
            // A second accepted send runs while this one is still in flight.
            $links->mailNewLink($guest->username, $config, function (string $other) use ($mail, &$inner): OutboundMessage {
                $inner = $other;

                return $mail($other);
            }, 'guest-sign-in');

            return $mail($token);
        }, 'guest-sign-in');

        $this->assertSame(1, GuestSignInLink::query()->where('username', $guest->username)->count());
        $statuses = [
            $this->flushHeaders()->postJson('/api/v1/auth/guest-sessions', ['token' => $outer])->getStatusCode(),
            $this->flushHeaders()->postJson('/api/v1/auth/guest-sessions', ['token' => $inner])->getStatusCode(),
        ];
        sort($statuses);
        $this->assertSame([200, 400], $statuses);
    }

    public function test_the_default_project_takes_no_collaborators(): void
    {
        $guest = $this->seedGuest();
        $default = collect($this->listProjects('bob')->assertOk()->json('list'))->firstWhere('isDefault', true);
        $this->assertIsArray($default);

        $this->addCollaborator('bob', (string) $default['id'], ['username' => $guest->username])
            ->assertStatus(409)->assertJsonPath('code', 'default_project');
    }

    public function test_a_guest_reaches_none_of_the_collaborator_routes(): void
    {
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();
        $this->withBearer($this->guestBearerToken($guest));

        $this->getJson('/api/v1/projects/'.$project['id'].'/collaborators')->assertForbidden();
        $this->postJson('/api/v1/projects/'.$project['id'].'/collaborators', ['email' => 'x@outside.example'])->assertForbidden();
        $this->deleteJson($this->collaboratorUrl($project['id'], $guest->username))->assertForbidden();
    }

    public function test_deleting_the_team_removes_the_collaborators(): void
    {
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->addCollaborator('bob', $project['id'], ['username' => $guest->username])->assertCreated();

        $this->assertAdminSetOk($this->adminDestroyTeam($this->orgAdminToken(), 'alice', 't1'));

        $this->assertSame(0, ProjectCollaborator::query()->count());
    }

    public function test_the_guest_is_not_put_in_any_team_or_given_a_dav_password(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        $username = (string) $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])->json('collaborator.username');

        $user = User::query()->where('username', $username)->firstOrFail();
        $this->assertTrue($user->isGuest());
        $this->assertFalse($user->hasLocalCredentials());
        $this->assertSame([], $this->app->make(TeamColleagues::class)->teamSlugsOf($username));
    }

    public function test_without_mail_an_existing_guest_is_added_and_no_link_reaches_the_team_admin(): void
    {
        config(['app.url' => 'http://localhost']);
        $guest = $this->seedGuest();
        $project = $this->createProject('bob', 't1', 'Launch');

        $response = $this->addCollaborator('bob', $project['id'], ['email' => (string) GuestIdentity::query()->where('username', $guest->username)->value('email_normalized')])->assertCreated();

        $response->assertJsonPath('collaborator.username', $guest->username)->assertJsonPath('invitationMailed', false);
        $this->assertDoesNotMatchRegularExpression('~[a-f0-9]{64}|guest/invitation|sign-?in~i', (string) $response->getContent());
        Mail::assertNothingSent();
    }

    public function test_without_mail_the_guest_is_added_and_no_link_reaches_the_team_admin(): void
    {
        config(['app.url' => 'http://localhost']);
        $project = $this->createProject('bob', 't1', 'Launch');

        $response = $this->addCollaborator('bob', $project['id'], ['email' => 'gina@outside.example'])->assertCreated();

        $response->assertJsonPath('invitationMailed', false);
        $this->assertStringNotContainsString('token', (string) $response->getContent());
        Mail::assertNothingSent();
    }

    public function test_invitation_mails_are_limited_per_team_admin(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        for ($i = 0; $i < ProjectCollaborators::INVITE_MAILS_PER_HOUR; $i++) {
            $this->addCollaborator('bob', $project['id'], ['email' => "g{$i}@outside.example"])->assertCreated();
        }

        $this->addCollaborator('bob', $project['id'], ['email' => 'one-more@outside.example'])
            ->assertStatus(429);
        $this->assertNull(GuestIdentity::query()->where('email_normalized', 'one-more@outside.example')->first());
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return TestResponse<Response>
     */
    private function addCollaborator(string $caller, string $projectId, array $payload): TestResponse
    {
        return $this->asUser($caller)->postJson('/api/v1/projects/'.$projectId.'/collaborators', $payload);
    }

    private function collaboratorUrl(string $projectId, string $username): string
    {
        return '/api/v1/projects/'.$projectId.'/collaborators/'.$username;
    }

    private function marker(string $team): int
    {
        return (int) ProjectMarker::query()->where('group_slug', $team)->value('marker');
    }

    private function orgAdminToken(): string
    {
        return $this->tokens['alice'] ??= $this->issueBearerTokenFor('alice');
    }
}
