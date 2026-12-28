<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Middleware\RequireNotExternal;
use Illuminate\Contracts\Http\Kernel;
use Illuminate\Routing\Route;
use Illuminate\Routing\Router;
use Tests\TestCase;

/**
 * Epic #2840 chunk B: every route a signed-in member reaches (`wgw.role:user` on a group or a
 * single route, plus `GET jmap/session` and the signaling group `rooms/{roomId}/*`) is either gated by `wgw.not-external` or on the allow list below with
 * its reason. A new member route fails here until someone decides which.
 */
final class ExternalRouteInventoryTest extends TestCase
{
    /**
     * Routes an invited guest may call. Access inside each still comes from grants; the reason
     * says why the route itself is safe for an external user.
     *
     * @var array<string, string>
     */
    private const ALLOWED = [
        'GET me' => 'own profile',
        // Row 12: GuestMeetRoomGate refuses the guest's own principal; a Team or Project room stays open.
        'POST meetings/rooms' => 'own principal refused by GuestMeetRoomGate',
        'PATCH meetings/rooms/{roomId}' => 'stored own principal refused by GuestMeetRoomGate',
        // Signaling has no wgw.role:user and is shared by Meet, collab (f_) and principal (p_)
        // rooms. MeetSignalingService runs GuestMeetRoomGate on join, poll, send, chat and relay
        // of an ad-hoc Meet room (row 12); collab and principal rooms keep their own checks.
        'POST rooms/{roomId}/participants' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'GET rooms/{roomId}/events' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'POST rooms/{roomId}/events' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'DELETE rooms/{roomId}/participants/{participantId}' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'GET rooms/{roomId}/configuration' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'POST rooms/{roomId}/messages' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'POST rooms/{roomId}/relay' => 'shared by Meet, collab and principal rooms; row 12 inside MeetSignalingService',
        'GET workspace/state' => 'own home state; lists only what grants reach',
        'GET settings/state' => 'own settings; nothing personal is created by reading it',
        'GET dav/capabilities' => 'static capability flags; DAV itself refuses guests (chunk A)',
        // Notifications and push for the guest's own account.
        'GET notifications' => 'own notifications',
        'POST notifications/ack' => 'own notifications',
        'POST notifications/local-ack' => 'own notifications',
        'POST notifications/{notificationId}/ack' => 'own notifications',
        'POST notifications/{notificationId}/local-ack' => 'own notifications',
        'GET notifications/push/vapid-public-key' => 'push for own account',
        'POST notifications/push/subscriptions' => 'push for own account',
        'DELETE notifications/push/subscriptions' => 'push for own account',
        // Drive: what a guest opens comes from share grants (DriveShareAuthorizer); the personal
        // root and the drive roots are refused in StoragePaths / DriveShareAuthorizer.
        'GET files' => 'grant-checked; personal root refused in StoragePaths',
        'GET files/context' => 'grant-checked',
        'GET files/node' => 'grant-checked; Docs opens by id',
        'POST files/rooms' => 'collab room of a readable file',
        'GET files/shared-with-me' => 'the guest landing lists this',
        // The bearer-only files group, shared with link sessions: every route checks the path's grant.
        'GET files/children' => 'grant-checked; a guest has no personal root (row 2)',
        'GET files/content' => 'grant-checked',
        'GET files/collaboration' => 'grant-checked',
        'PUT files/collaboration' => 'grant-checked; edit needs an edit grant',
        'POST files/collaboration/updates' => 'grant-checked; edit needs an edit grant',
        'GET files/collaboration/archive' => 'grant-checked',
        'GET files/versions' => 'grant-checked; viewers get 404',
        'GET files/versions/{versionId}/content' => 'grant-checked; viewers get 404',
        'POST files/versions' => 'grant-checked; edit needs an edit grant',
        'POST files/versions/checkpoints' => 'grant-checked; edit needs an edit grant',
        'PATCH files/versions/{versionId}' => 'grant-checked; edit needs an edit grant',
        'POST files/versions/{versionId}/restore' => 'grant-checked; edit needs an edit grant',
        'POST files/download-tickets' => 'grant-checked per path',
        'POST jmap/guest' => 'link sessions only: GuestUploadGate refuses a token without a share session',
        'POST jmap/guest/upload/{accountId}' => 'link sessions only: GuestUploadGate refuses a token without a share session',
        'GET files/shares' => 'shares the caller owns or reaches; a guest owns none',
        'POST files/shares' => 'needs ownership of the path, and DriveShareOwnerReach gives a guest none',
        'GET files/shares/at-path' => 'grant-checked',
        'POST files/shares/public/revoke-all' => 'own public links only',
        'GET files/shares/{shareId}' => 'grant-checked',
        'PATCH files/shares/{shareId}' => 'owner only',
        'DELETE files/shares/{shareId}' => 'owner only',
        'GET files/shares/{shareId}/invites' => 'owner only',
        'POST files/shares/{shareId}/invites' => 'owner only',
        'POST files/shares/{shareId}/invites/{inviteId}/resend' => 'owner only',
        'DELETE files/shares/{shareId}/invites/{inviteId}' => 'owner only',
        'POST files/star' => 'own stars on readable files',
        'DELETE files/star' => 'own stars',
        'GET files/starred' => 'own stars',
        'GET files/threads' => 'Docs comments, grant-checked',
        'POST files/threads' => 'Docs comments, grant-checked (comment access)',
        'GET files/threads/changes' => 'Docs comments, grant-checked',
        'PATCH files/threads/{threadId}' => 'Docs comments, grant-checked',
        'POST files/threads/{threadId}/reactions' => 'Docs comments, grant-checked',
        'POST files/threads/{threadId}/replies' => 'Docs comments, grant-checked',
        'GET link-previews/images/{imageId}' => 'images inside documents the guest reads',
        'POST link-previews' => 'paste a link while editing a shared document',
        // JMAP: one route for every method. The Session and `using` leave out Mail, Contacts,
        // Availability and Quota for a guest (ExternalUserGate::EXCLUDED_JMAP_CAPABILITIES);
        // Calendar/set and Notebook/set creates are refused in the repositories.
        'POST jmap' => 'capability set per user; personal creates refused in repositories',
        'GET jmap/session' => 'capability set per user',
        'GET jmap/events/{types}/{closeafter}/{ping}' => 'push types follow the capability set',
        'POST jmap/upload/{accountId}' => 'blob upload to the own account, attached only where grants allow',
        'GET jmap/download/{accountId}/{blobId}/{name}' => 'grant-checked download',
        'POST jmap/download-tickets/{accountId}' => 'grant-checked download',
        'POST jmap/folder-download-tickets/{accountId}' => 'grant-checked download',
        // Collections reached through a grant (Calendars, Notes, Chat stay for #2841). Creating
        // one of their own is refused in the repositories (assertMayCreatePersonal).
        'GET calendars/scheduling/notifications' => 'own scheduling inbox, empty for a guest',
        'DELETE calendars/scheduling/notifications/{notificationId}' => 'own scheduling inbox',
        'POST calendars/scheduling/notifications/{notificationId}/respond' => 'own scheduling inbox',
        'GET tasks/capabilities' => 'static flags',
        'GET tasks/tasklists' => 'lists only lists the guest reaches',
        'POST tasks/tasklists' => 'personal create refused in TaskListRepository',
        'GET tasks/tasklists/changes' => 'reached lists only',
        'GET tasks/tasklists/{taskListId}' => 'access-checked',
        'PATCH tasks/tasklists/{taskListId}' => 'access-checked',
        'DELETE tasks/tasklists/{taskListId}' => 'access-checked',
        'GET tasks/tasklists/{taskListId}/members' => 'names inside a list the guest may open (#1915)',
        'GET tasks/items' => 'access-checked',
        'POST tasks/items' => 'into a list the guest may write',
        'POST tasks/items/query' => 'access-checked',
        'GET tasks/items/{taskId}' => 'access-checked',
        'PUT tasks/items/{taskId}' => 'access-checked',
        'PATCH tasks/items/{taskId}' => 'access-checked',
        'DELETE tasks/items/{taskId}' => 'access-checked',
        'GET tasks/items/{taskId}/text' => 'access-checked',
        'PUT tasks/items/{taskId}/text' => 'access-checked',
        'POST tasks/items/{taskId}/text/updates' => 'access-checked',
        'GET tasks/items/{taskId}/text/archive' => 'access-checked',
        'GET notes/notebooks' => 'reached notebooks only',
        'POST notes/notebooks' => 'personal create refused in NotebookRepository',
        'GET notes/notebooks/changes' => 'reached notebooks only',
        'GET notes/notebooks/{notebookId}' => 'access-checked',
        'PATCH notes/notebooks/{notebookId}' => 'access-checked',
        'DELETE notes/notebooks/{notebookId}' => 'access-checked',
        'GET notes/items' => 'access-checked',
        'POST notes/items' => 'into a notebook the guest may write',
        'GET notes/items/changes' => 'access-checked',
        'GET notes/items/{noteId}' => 'access-checked',
        'PUT notes/items/{noteId}' => 'access-checked',
        'POST notes/items/{noteId}/updates' => 'access-checked',
        'GET notes/items/{noteId}/archive' => 'access-checked',
        'PATCH notes/items/{noteId}' => 'access-checked',
        'DELETE notes/items/{noteId}' => 'access-checked',
        'POST notes/items/{noteId}/star' => 'own star',
        'DELETE notes/items/{noteId}/star' => 'own star',
        'GET chat/channels' => 'reached channels only',
        'POST chat/channels' => 'personal channel and ad-hoc meeting refused in ChatChannelRepository',
        'GET chat/channels/changes' => 'reached channels only',
        'GET chat/channels/{channelId}' => 'access-checked',
        'PATCH chat/channels/{channelId}' => 'access-checked',
        'DELETE chat/channels/{channelId}' => 'access-checked',
        'GET chat/channels/{channelId}/messages' => 'access-checked',
        'POST chat/channels/{channelId}/messages' => 'access-checked',
        'POST chat/channels/{channelId}/images' => 'access-checked',
        'POST chat/channels/{channelId}/file-access' => 'access-checked',
        'PUT chat/channels/{channelId}/read-marker' => 'own read marker',
        'POST chat/dms' => 'a collaborator opens a DM with a Team member of their Project only (#2841)',
        'GET chat/dm-people' => 'Project DM people only (#2841)',
        'GET chat/messages/changes' => 'reached channels only',
        'PATCH chat/messages/{messageId}' => 'author only',
        'DELETE chat/messages/{messageId}' => 'author only',
        'POST chat/messages/{messageId}/reactions' => 'access-checked',
        // Shared threads (#2173): the subject type checks access.
        'GET threads/{subjectType}/{subjectId}/changes' => 'subject access-checked',
        'GET threads/{subjectType}/{subjectId}/entries' => 'subject access-checked',
        'POST threads/{subjectType}/{subjectId}/entries' => 'subject access-checked',
        'PATCH threads/{subjectType}/{subjectId}/entries/{entryId}' => 'author only',
        'DELETE threads/{subjectType}/{subjectId}/entries/{entryId}' => 'author only',
        'POST threads/{subjectType}/{subjectId}/entries/{entryId}/reactions' => 'subject access-checked',
        // Projects of the caller's Teams: a guest is in none, so the list is empty. Writes are gated.
        'GET projects' => 'membership read; a guest sees only the Projects they collaborate on (#2841)',
        'GET projects/{projectId}' => 'membership read; 404 for a guest outside the Project (#2841)',
        'GET projects/{projectId}/people' => 'Project audience; a guest reads it only for a Project they collaborate on (#2841)',
    ];

    public function test_every_member_route_is_gated_or_allowed(): void
    {
        $ungated = [];
        $gatedButAllowed = [];
        foreach ($this->memberRoutes() as $key => $route) {
            $gated = in_array('wgw.not-external', $route->gatherMiddleware(), true);
            if ($gated && isset(self::ALLOWED[$key])) {
                $gatedButAllowed[] = $key;
            }
            if (! $gated && ! isset(self::ALLOWED[$key])) {
                $ungated[] = $key;
            }
        }

        $this->assertSame([], $ungated, "Member routes neither gated by wgw.not-external nor allowed for externals:\n".implode("\n", $ungated));
        $this->assertSame([], $gatedButAllowed, 'Gated routes still on the allow list');
    }

    public function test_the_allow_list_names_existing_member_routes(): void
    {
        $stale = array_values(array_diff(array_keys(self::ALLOWED), array_keys($this->memberRoutes())));

        $this->assertSame([], $stale, 'Allow-list entries without a member route');
    }

    public function test_the_gate_runs_after_authentication(): void
    {
        // Aliases and the priority list land on the router when the HTTP kernel resolves.
        $this->app->make(Kernel::class);
        $router = $this->app->make(Router::class);
        foreach ($this->memberRoutes() as $key => $route) {
            if (! in_array('wgw.not-external', $route->gatherMiddleware(), true)) {
                continue;
            }
            $sorted = $router->gatherRouteMiddleware($route);
            $auth = array_search(AuthenticateWgwApi::class, $sorted, true);
            $gate = array_search(RequireNotExternal::class, $sorted, true);
            $this->assertIsInt($auth, $key);
            $this->assertIsInt($gate, $key);
            $this->assertLessThan($gate, $auth, $key.': wgw.not-external must run after wgw.auth');
        }
    }

    public function test_every_oauth_bearer_route_refuses_a_guest_after_authentication(): void
    {
        // `/mcp` authenticates with an OAuth bearer (`auth:api`), outside the member routes above.
        $this->app->make(Kernel::class);
        $router = $this->app->make(Router::class);
        $checked = [];
        foreach ($router->getRoutes()->getRoutes() as $route) {
            if (! in_array('auth:api', $route->gatherMiddleware(), true)) {
                continue;
            }
            $key = implode('|', $route->methods()).' '.$route->uri();
            $checked[] = $key;
            $this->assertContains('wgw.not-external', $route->gatherMiddleware(), $key);
            $sorted = $router->gatherRouteMiddleware($route);
            $auth = array_search('Illuminate\\Auth\\Middleware\\Authenticate:api', $sorted, true);
            $gate = array_search(RequireNotExternal::class, $sorted, true);
            $this->assertIsInt($auth, $key);
            $this->assertIsInt($gate, $key);
            $this->assertLessThan($gate, $auth, $key.': wgw.not-external must run after auth:api');
        }
        $this->assertContains('POST mcp', $checked);
    }

    /**
     * @return array<string, Route> keyed "METHOD uri" without the api/v1 prefix
     */
    private function memberRoutes(): array
    {
        $routes = [];
        foreach ($this->app->make(Router::class)->getRoutes()->getRoutes() as $route) {
            $uri = $route->uri();
            if (! str_starts_with($uri, 'api/v1/')) {
                continue;
            }
            $path = substr($uri, strlen('api/v1/'));
            $middleware = $route->gatherMiddleware();
            // Every route a signed-in guest reaches: the member group, the routes that need only a
            // bearer (`wgw.auth`, such as the files group shared with link sessions), `jmap/session`
            // and the shared `rooms/*` group. Admin routes are refused by role already.
            $signedIn = in_array('wgw.role:user', $middleware, true) || in_array('wgw.auth', $middleware, true);
            if (in_array('wgw.role:admin', $middleware, true)
                || (! $signedIn && $path !== 'jmap/session' && ! str_starts_with($path, 'rooms/{roomId}/'))) {
                continue;
            }
            foreach ($route->methods() as $method) {
                if ($method !== 'HEAD') {
                    $routes[$method.' '.$path] = $route;
                }
            }
        }
        ksort($routes);

        return $routes;
    }
}
