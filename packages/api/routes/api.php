<?php

declare(strict_types=1);

use App\Http\Controllers\Api\V1\Admin\AppUrlController as AdminAppUrlController;
use App\Http\Controllers\Api\V1\Admin\GroupMemberController as AdminGroupMemberController;
use App\Http\Controllers\Api\V1\Admin\GroupsController as AdminGroupsController;
use App\Http\Controllers\Api\V1\Admin\MailDeliveryTestController as AdminMailDeliveryTestController;
use App\Http\Controllers\Api\V1\Admin\MfaResetsController as AdminMfaResetsController;
use App\Http\Controllers\Api\V1\Admin\SearchJobController as AdminSearchJobController;
use App\Http\Controllers\Api\V1\Admin\SecurityPolicyController as AdminSecurityPolicyController;
use App\Http\Controllers\Api\V1\Admin\SettingsController as AdminSettingsController;
use App\Http\Controllers\Api\V1\Admin\StateController as AdminStateController;
use App\Http\Controllers\Api\V1\Admin\StorageController as AdminStorageController;
use App\Http\Controllers\Api\V1\Admin\UpdateBackupController as AdminUpdateBackupController;
use App\Http\Controllers\Api\V1\Admin\UpdateChannelController as AdminUpdateChannelController;
use App\Http\Controllers\Api\V1\Admin\UpdateJobController as AdminUpdateJobController;
use App\Http\Controllers\Api\V1\Admin\UpdateLogController as AdminUpdateLogController;
use App\Http\Controllers\Api\V1\Admin\UpdateProgressController as AdminUpdateProgressController;
use App\Http\Controllers\Api\V1\Admin\UpdateStateController as AdminUpdateStateController;
use App\Http\Controllers\Api\V1\Admin\UsersController as AdminUsersController;
use App\Http\Controllers\Api\V1\Auth\ConsumePasswordResetController;
use App\Http\Controllers\Api\V1\Auth\ForkController;
use App\Http\Controllers\Api\V1\Auth\JwksController;
use App\Http\Controllers\Api\V1\Auth\MeController;
use App\Http\Controllers\Api\V1\Auth\MfaChallengeController;
use App\Http\Controllers\Api\V1\Auth\RefreshController;
use App\Http\Controllers\Api\V1\Auth\RequestPasswordResetController;
use App\Http\Controllers\Api\V1\Auth\RevokeController;
use App\Http\Controllers\Api\V1\Auth\TokenController;
use App\Http\Controllers\Api\V1\Calendars\AvailabilityPublicLinkController;
use App\Http\Controllers\Api\V1\Calendars\CalendarAvailabilityController;
use App\Http\Controllers\Api\V1\Calendars\CalendarEventImportController;
use App\Http\Controllers\Api\V1\Calendars\CalendarFeedsController;
use App\Http\Controllers\Api\V1\Calendars\CalendarReplyMailboxController;
use App\Http\Controllers\Api\V1\Calendars\CalendarRsvpController;
use App\Http\Controllers\Api\V1\Calendars\CalendarSchedulingNotificationsController;
use App\Http\Controllers\Api\V1\Calendars\CalendarSubscriptionsController;
use App\Http\Controllers\Api\V1\Calendars\CalendarWorkingHoursController;
use App\Http\Controllers\Api\V1\Chat\ChatChannelsController;
use App\Http\Controllers\Api\V1\Chat\ChatFileAccessController;
use App\Http\Controllers\Api\V1\Chat\ChatImagesController;
use App\Http\Controllers\Api\V1\Chat\ChatMessagesController;
use App\Http\Controllers\Api\V1\Contacts\ContactArchiveImportController;
use App\Http\Controllers\Api\V1\Contacts\ContactCardImportController;
use App\Http\Controllers\Api\V1\Dav\CapabilitiesController as DavCapabilitiesController;
use App\Http\Controllers\Api\V1\Files\DocsThreadsController;
use App\Http\Controllers\Api\V1\Files\DriveDownloadTicketController;
use App\Http\Controllers\Api\V1\Files\DriveSharesController;
use App\Http\Controllers\Api\V1\Files\DriveShareSessionsController;
use App\Http\Controllers\Api\V1\Files\FileNodeLocateController;
use App\Http\Controllers\Api\V1\Files\FilesCollabLogController;
use App\Http\Controllers\Api\V1\Files\FilesController;
use App\Http\Controllers\Api\V1\Files\FileVersionsController;
use App\Http\Controllers\Api\V1\Home\StateController as HomeStateController;
use App\Http\Controllers\Api\V1\Installer\ActionController as InstallerActionController;
use App\Http\Controllers\Api\V1\Installer\BootstrapController as InstallerBootstrapController;
use App\Http\Controllers\Api\V1\Jmap\JmapApiController;
use App\Http\Controllers\Api\V1\Jmap\JmapBlobController;
use App\Http\Controllers\Api\V1\Jmap\JmapDownloadTicketController;
use App\Http\Controllers\Api\V1\Jmap\JmapEventSourceController;
use App\Http\Controllers\Api\V1\Jmap\JmapFolderDownloadTicketController;
use App\Http\Controllers\Api\V1\Jmap\JmapSessionController;
use App\Http\Controllers\Api\V1\LinkPreviews\LinkPreviewsController;
use App\Http\Controllers\Api\V1\Mail\MailAccountController;
use App\Http\Controllers\Api\V1\Mail\MailImageController;
use App\Http\Controllers\Api\V1\Mail\MailImageSendersController;
use App\Http\Controllers\Api\V1\Meetings\MeetingsController;
use App\Http\Controllers\Api\V1\Native\DiscoveryController as NativeDiscoveryController;
use App\Http\Controllers\Api\V1\Native\TokensController as NativeTokensController;
use App\Http\Controllers\Api\V1\Notes\NotebooksController;
use App\Http\Controllers\Api\V1\Notes\NotesController;
use App\Http\Controllers\Api\V1\Notify\NotificationsController;
use App\Http\Controllers\Api\V1\Notify\PushSubscriptionsController;
use App\Http\Controllers\Api\V1\Projects\ProjectCollaboratorsController;
use App\Http\Controllers\Api\V1\Projects\ProjectPeopleController;
use App\Http\Controllers\Api\V1\Projects\ProjectsController;
use App\Http\Controllers\Api\V1\Rooms\RoomSessionController;
use App\Http\Controllers\Api\V1\Search\UnifiedSearchController;
use App\Http\Controllers\Api\V1\Search\UnifiedSearchDownloadController;
use App\Http\Controllers\Api\V1\Security\CspReportController;
use App\Http\Controllers\Api\V1\Settings\AppPasswordsController as SettingsAppPasswordsController;
use App\Http\Controllers\Api\V1\Settings\DevicesController as SettingsDevicesController;
use App\Http\Controllers\Api\V1\Settings\McpGrantsController as SettingsMcpGrantsController;
use App\Http\Controllers\Api\V1\Settings\ProfileController as SettingsProfileController;
use App\Http\Controllers\Api\V1\Settings\StateController as SettingsStateController;
use App\Http\Controllers\Api\V1\Settings\TotpController as SettingsTotpController;
use App\Http\Controllers\Api\V1\System\CapabilitiesController;
use App\Http\Controllers\Api\V1\System\HealthController;
use App\Http\Controllers\Api\V1\Tasks\CapabilitiesController as TasksCapabilitiesController;
use App\Http\Controllers\Api\V1\Tasks\TaskCalendarsController;
use App\Http\Controllers\Api\V1\Tasks\TaskImportController;
use App\Http\Controllers\Api\V1\Tasks\TaskListMembersController;
use App\Http\Controllers\Api\V1\Tasks\TasksController;
use App\Http\Controllers\Api\V1\Tasks\TaskTextController;
use App\Http\Controllers\Api\V1\Teams\TeamMembersController;
use App\Http\Controllers\Api\V1\Threads\ThreadsController;
use App\Http\Middleware\CspReportBodyLimit;
use App\Http\Middleware\VersionCheckpointBodyLimit;
use App\Http\RateLimiting\GuestUploadRateLimiters;
use App\Http\RateLimiting\JmapPushRateLimiters;
use App\Http\RateLimiting\MailImageRateLimiters;
use App\Http\RateLimiting\RtcRoomRateLimiters;
use App\Http\RateLimiting\VersionRateLimiters;
use App\Services\Jmap\Download\DownloadTicketService;
use Illuminate\Cookie\Middleware\AddQueuedCookiesToResponse;
use Illuminate\Cookie\Middleware\EncryptCookies;
use Illuminate\Session\Middleware\StartSession;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Greenfield REST API (OpenAPI: packages/api/openapi/openapi.json)
|--------------------------------------------------------------------------
*/

Route::get('health', HealthController::class);
Route::get('capabilities', CapabilitiesController::class);
Route::get('native/discovery', NativeDiscoveryController::class)->middleware('throttle:60,1');
// Counted per address before anything is looked up.
Route::post('native/tokens', [NativeTokensController::class, 'store'])->middleware('throttle:120,1,native-tokens');
Route::post('native/tokens/revocations', [NativeTokensController::class, 'revoke'])->middleware('throttle:120,1,native-tokens');
Route::post('csp-reports', CspReportController::class)
    ->middleware(['throttle:60,1', CspReportBodyLimit::class]);

Route::get('.well-known/jwks.json', JwksController::class);

Route::post('auth/token', TokenController::class);
Route::post('auth/refresh', RefreshController::class);
// Each call starts a new session, so it is capped like a sign-in.
Route::post('auth/fork', ForkController::class)->middleware('throttle:10,1');
Route::post('auth/revoke', RevokeController::class);
Route::post('auth/password-resets', RequestPasswordResetController::class);

// Download ticket URL (#1500): no Authorization header — the hashed 256-bit
// secret, its session binding, and a per-request rights check guard it.
Route::get('jmap/download-ticket/{secret}/{name}', [JmapDownloadTicketController::class, 'show'])
    ->where('secret', DownloadTicketService::SECRET_PATTERN)
    ->where('name', '[^/]+')
    ->middleware('throttle:240,1');
// Folder zip ticket URL (#1621): the same guards, bound to a folder node.
Route::get('jmap/folder-download-ticket/{secret}/{name}', [JmapFolderDownloadTicketController::class, 'show'])
    ->where('secret', DownloadTicketService::SECRET_PATTERN)
    ->where('name', '[^/]+')
    ->middleware('throttle:240,1');
Route::post('auth/mfa-challenges/{challenge}/verification', [MfaChallengeController::class, 'verify'])
    ->where('challenge', '[A-Za-z0-9]{1,128}');
Route::post('auth/mfa-challenges/{challenge}/replacement', [MfaChallengeController::class, 'replace'])
    ->where('challenge', '[A-Za-z0-9]{1,128}');
Route::post('auth/mfa-challenges/{challenge}/setup', [MfaChallengeController::class, 'setUp'])
    ->where('challenge', '[A-Za-z0-9]{1,128}');
Route::post('auth/mfa-challenges/{challenge}/skip', [MfaChallengeController::class, 'skip'])
    ->where('challenge', '[A-Za-z0-9]{1,128}');
Route::post('auth/password-resets/{token}', ConsumePasswordResetController::class)
    ->where('token', '[A-Fa-f0-9]+');

Route::get('calendar/rsvp/{token}', [CalendarRsvpController::class, 'show'])
    ->where('token', '[A-Za-z0-9]+');
Route::post('calendar/rsvp/{token}', [CalendarRsvpController::class, 'respond'])
    ->where('token', '[A-Za-z0-9]+');
Route::get('calendars/feeds/{token}', [CalendarFeedsController::class, 'publicShow'])
    ->where('token', '[A-Za-z0-9]+(?:\\.ics)?');
Route::get('calendars/availability/feeds/{token}', [AvailabilityPublicLinkController::class, 'publicShow'])
    ->where('token', '[A-Za-z0-9]+(?:\\.ics)?');

Route::post('meetings/rooms', [MeetingsController::class, 'store'])
    ->middleware(['wgw.auth', 'throttle:wgw-api', 'wgw.role:user']);
// Guests read room status before they join, so this stays unauthenticated.
// It is not on the account bucket, and not on the room limiter: that limiter
// resolves the actor with the same Basic check, which would consume a login attempt.
Route::get('meetings/rooms/{roomId}', [MeetingsController::class, 'show'])
    ->where('roomId', '[A-Za-z0-9_-]+');
Route::patch('meetings/rooms/{roomId}', [MeetingsController::class, 'update'])
    ->middleware(['wgw.auth', 'throttle:wgw-api', 'wgw.role:user'])
    ->where('roomId', '[A-Za-z0-9_-]+');

// Signaling is unauthenticated by design (guests join meetings with a session
// key), so every room route carries the per-actor throttle from
// RtcRoomRateLimiters — otherwise one script owns the whole table.
Route::middleware('throttle:'.RtcRoomRateLimiters::ROOMS)->group(function (): void {
    Route::post('rooms/{roomId}/participants', [RoomSessionController::class, 'storeParticipant'])
        ->middleware('throttle:'.RtcRoomRateLimiters::ANONYMOUS_JOIN)
        ->where('roomId', '[A-Za-z0-9_.-]+');
    Route::get('rooms/{roomId}/events', [RoomSessionController::class, 'indexEvents'])
        ->where('roomId', '[A-Za-z0-9_.-]+');
    Route::post('rooms/{roomId}/events', [RoomSessionController::class, 'storeEvent'])
        ->where('roomId', '[A-Za-z0-9_.-]+');
    Route::delete('rooms/{roomId}/participants/{participantId}', [RoomSessionController::class, 'destroyParticipant'])
        ->where('roomId', '[A-Za-z0-9_.-]+')
        ->where('participantId', '[A-Za-z0-9_-]+|me');
    Route::get('rooms/{roomId}/configuration', [RoomSessionController::class, 'configuration'])
        ->where('roomId', '[A-Za-z0-9_.-]+');
    Route::post('rooms/{roomId}/messages', [RoomSessionController::class, 'storeMessage'])
        ->where('roomId', '[A-Za-z0-9_.-]+');
    Route::post('rooms/{roomId}/relay', [RoomSessionController::class, 'storeRelay'])
        ->middleware('throttle:'.RtcRoomRateLimiters::RELAY)
        ->where('roomId', '[A-Za-z0-9_.-]+');
});

Route::middleware([
    EncryptCookies::class,
    AddQueuedCookiesToResponse::class,
    StartSession::class,
])->group(function (): void {
    // One request at a time per session: the wizard state lives in a file
    // session, and two overlapping requests would write it in turn (#3115).
    Route::get('installer/bootstrap', InstallerBootstrapController::class)->block(120, 60);
    Route::post('installer/action', InstallerActionController::class)->block(120, 60);
});

$filesSession = [
    EncryptCookies::class,
    AddQueuedCookiesToResponse::class,
    StartSession::class,
];

Route::middleware(['wgw.auth', 'throttle:wgw-api', 'wgw.role:user'])->group(function () use ($filesSession): void {
    Route::get('me', MeController::class);
    Route::get('workspace/state', HomeStateController::class);
    Route::get('dav/capabilities', DavCapabilitiesController::class);

    Route::get('notifications', [NotificationsController::class, 'index']);
    // The batch acks stay (#2986): the tray, "Mark all read", Docs and rows of other
    // screens use them. Rows of an open Meet channel go with its read-marker post
    // (`notificationIds`), so a chat message no longer costs a reader these two.
    Route::post('notifications/ack', [NotificationsController::class, 'ackBatch']);
    Route::post('notifications/local-ack', [NotificationsController::class, 'ackLocalBatch']);
    Route::post('notifications/{notificationId}/ack', [NotificationsController::class, 'ack']);
    Route::post('notifications/{notificationId}/local-ack', [NotificationsController::class, 'ackLocal']);
    Route::get('notifications/push/vapid-public-key', [PushSubscriptionsController::class, 'publicKey']);
    Route::post('notifications/push/subscriptions', [PushSubscriptionsController::class, 'store']);
    Route::delete('notifications/push/subscriptions', [PushSubscriptionsController::class, 'destroy']);

    // Drive cwd uses Laravel session (DriveSessionStore). Share CRUD does not — keep it
    // off StartSession so SESSION_DRIVER=database without a sessions table cannot 500 the dialog.
    Route::get('files/shares', [DriveSharesController::class, 'index']);
    Route::post('files/shares', [DriveSharesController::class, 'store']);
    Route::get('files/shares/at-path', [DriveSharesController::class, 'atPath']);
    Route::get('files/shares/principals', [DriveSharesController::class, 'principals'])->middleware('wgw.not-external');
    Route::post('files/shares/public/revoke-all', [DriveSharesController::class, 'revokeAllPublic']);
    Route::get('files/shares/by-principal', [DriveSharesController::class, 'byPrincipal'])->middleware('wgw.not-external');
    Route::get('files/shares/{shareId}', [DriveSharesController::class, 'show'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::patch('files/shares/{shareId}', [DriveSharesController::class, 'update'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::delete('files/shares/{shareId}', [DriveSharesController::class, 'destroy'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::get('files/shares/{shareId}/invites', [DriveSharesController::class, 'indexInvites'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::post('files/shares/{shareId}/invites', [DriveSharesController::class, 'storeInvite'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::post('files/shares/{shareId}/invites/{inviteId}/resend', [DriveSharesController::class, 'resendInvite'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
        ->where('inviteId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::delete('files/shares/{shareId}/invites/{inviteId}', [DriveSharesController::class, 'destroyInvite'])
        ->where('shareId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
        ->where('inviteId', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}');
    Route::get('files/shared-with-me', [DriveSharesController::class, 'sharedWithMe']);

    // FileNode id <-> current path for a readable file; Docs opens by id (#1751).
    Route::get('files/node', FileNodeLocateController::class);

    // Docs comment/suggestion threads (Task #749): VJOURNAL in a DAV-hidden
    // owner pool, keyed by ?path=, ACL via DriveShareAuthorizer only.
    Route::get('files/threads/changes', [DocsThreadsController::class, 'changes']);
    Route::get('files/threads', [DocsThreadsController::class, 'index']);
    Route::post('files/threads', [DocsThreadsController::class, 'store']);
    Route::post('files/threads/{threadId}/replies', [DocsThreadsController::class, 'reply'])
        ->where('threadId', '[^/]+');
    Route::post('files/threads/{threadId}/reactions', [DocsThreadsController::class, 'toggleReaction'])
        ->where('threadId', '[^/]+');
    Route::patch('files/threads/{threadId}', [DocsThreadsController::class, 'patch'])
        ->where('threadId', '[^/]+');

    // Shared threads (#2173): any registered subject type, such as `task`.
    // The subject type checks access; docs/architecture/threads.md.
    Route::prefix('threads/{subjectType}/{subjectId}')
        ->where(['subjectType' => '[^/]+', 'subjectId' => '[A-Za-z0-9_.#-]+', 'entryId' => '[^/]+'])
        ->group(function (): void {
            Route::get('entries', [ThreadsController::class, 'index']);
            Route::post('entries', [ThreadsController::class, 'store']);
            Route::patch('entries/{entryId}', [ThreadsController::class, 'update']);
            Route::delete('entries/{entryId}', [ThreadsController::class, 'destroy']);
            Route::post('entries/{entryId}/reactions', [ThreadsController::class, 'toggleReaction']);
            Route::get('changes', [ThreadsController::class, 'changes']);
        });

    Route::middleware($filesSession)->group(function (): void {
        Route::get('files/context', [FilesController::class, 'context']);
        Route::get('files', [FilesController::class, 'index']);
        Route::post('files/star', [FilesController::class, 'star']);
        Route::delete('files/star', [FilesController::class, 'unstar']);
        Route::get('files/starred', [FilesController::class, 'starred']);
        Route::post('files/rooms', [FilesController::class, 'resolveRoom']);
    });

    Route::get('search/results', UnifiedSearchController::class)->middleware('wgw.not-external');
    Route::get('search/results/{resultId}/content', [UnifiedSearchDownloadController::class, 'contentByResultId'])
        ->where('resultId', '.+')->middleware('wgw.not-external');

    Route::get('settings/state', SettingsStateController::class);
    // The caller's own IMAP and SMTP account for Mail (#401).
    Route::get('mail/account', [MailAccountController::class, 'show'])->middleware('wgw.not-external');
    Route::put('mail/account', [MailAccountController::class, 'update'])->middleware('wgw.not-external');
    Route::post('mail/account/test', [MailAccountController::class, 'test'])->middleware('wgw.not-external');
    Route::post('mail/account/discover', [MailAccountController::class, 'discover'])->middleware('wgw.not-external');
    Route::put('mail/account/drive-folder', [MailAccountController::class, 'driveFolder'])->middleware('wgw.not-external');
    Route::delete('mail/account', [MailAccountController::class, 'destroy'])->middleware('wgw.not-external');
    // Senders whose remote images this user always loads ("Always from this sender").
    Route::get('mail/image-senders', [MailImageSendersController::class, 'index'])->middleware('wgw.not-external');
    Route::post('mail/image-senders', [MailImageSendersController::class, 'store'])->middleware('wgw.not-external');
    Route::delete('mail/image-senders/{senderId}', [MailImageSendersController::class, 'destroy'])->middleware('wgw.not-external');
    // Remote images in mail, through the server's proxy and cache; only URLs signed in Email/get.
    Route::get('mail/images', [MailImageController::class, 'show'])
        ->middleware(['wgw.not-external', 'throttle:'.MailImageRateLimiters::NAME]);
    // Member management by a team admin of the Team or an organization admin (#2278).
    // The controller answers a Team the caller may not manage like an unknown Team.
    Route::prefix('teams/{teamSlug}')->middleware('wgw.not-external')->where(['teamSlug' => '[a-z0-9_-]+', 'username' => '[a-z0-9_-]+'])
        ->group(function (): void {
            Route::get('members', [TeamMembersController::class, 'index']);
            Route::get('member-candidates', [TeamMembersController::class, 'candidates']);
            Route::put('members/{username}', [TeamMembersController::class, 'store']);
            Route::delete('members/{username}', [TeamMembersController::class, 'destroy']);
            Route::put('admins/{username}', [TeamMembersController::class, 'appoint']);
            Route::delete('admins/{username}', [TeamMembersController::class, 'dismiss']);
            // The Team's mail account (#401): Team admins only.
            Route::get('mail/account', [MailAccountController::class, 'show']);
            Route::put('mail/account', [MailAccountController::class, 'update']);
            Route::post('mail/account/test', [MailAccountController::class, 'test']);
            Route::post('mail/account/discover', [MailAccountController::class, 'discover']);
            Route::put('mail/account/drive-folder', [MailAccountController::class, 'driveFolder']);
            Route::delete('mail/account', [MailAccountController::class, 'destroy']);
        });
    // Projects of the caller's Teams (#817): membership reads, the team-admin role writes.
    Route::get('projects', [ProjectsController::class, 'index']);
    Route::post('projects', [ProjectsController::class, 'store'])->middleware('wgw.not-external');
    Route::get('projects/{projectId}', [ProjectsController::class, 'show'])->where('projectId', '[0-9a-z]{26}');
    Route::patch('projects/{projectId}', [ProjectsController::class, 'update'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    Route::post('projects/{projectId}/archive', [ProjectsController::class, 'archive'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    Route::post('projects/{projectId}/unarchive', [ProjectsController::class, 'unarchive'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    Route::delete('projects/{projectId}', [ProjectsController::class, 'destroy'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    // Collaborators from outside the organization (#2841): members list, team admins add and remove.
    // Pickers inside a Project's items, for its Team members and its collaborators alike (#2841).
    Route::get('projects/{projectId}/people', [ProjectPeopleController::class, 'index'])->where('projectId', '[0-9a-z]{26}');
    Route::get('projects/{projectId}/collaborators', [ProjectCollaboratorsController::class, 'index'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    Route::post('projects/{projectId}/collaborators', [ProjectCollaboratorsController::class, 'store'])->where('projectId', '[0-9a-z]{26}')->middleware('wgw.not-external');
    Route::delete('projects/{projectId}/collaborators/{username}', [ProjectCollaboratorsController::class, 'destroy'])
        ->where(['projectId' => '[0-9a-z]{26}', 'username' => '[A-Za-z0-9_.@-]{1,255}'])->middleware('wgw.not-external');
    Route::put('settings/profile', SettingsProfileController::class)->middleware('wgw.not-external');
    Route::post('settings/totp', [SettingsTotpController::class, 'start'])->middleware('wgw.not-external');
    Route::delete('settings/totp', [SettingsTotpController::class, 'disable'])->middleware('wgw.not-external');
    Route::post('settings/totp/confirmation', [SettingsTotpController::class, 'confirm'])->middleware('wgw.not-external');
    Route::post('settings/totp/recovery-codes', [SettingsTotpController::class, 'recoveryCodes'])->middleware('wgw.not-external');
    Route::get('settings/app-passwords', [SettingsAppPasswordsController::class, 'index'])->middleware('wgw.not-external');
    Route::post('settings/app-passwords', [SettingsAppPasswordsController::class, 'store'])->middleware('wgw.not-external');
    Route::post('settings/app-passwords/revocations', [SettingsAppPasswordsController::class, 'revokeAll'])->middleware('wgw.not-external');
    Route::delete('settings/app-passwords/{appPasswordId}', [SettingsAppPasswordsController::class, 'destroy'])
        ->whereNumber('appPasswordId')->middleware('wgw.not-external');
    Route::get('settings/devices', [SettingsDevicesController::class, 'index'])->middleware('wgw.not-external');
    Route::delete('settings/devices/{deviceId}', [SettingsDevicesController::class, 'destroy'])
        ->where('deviceId', '[0-9A-Za-z]{26}')->middleware('wgw.not-external');
    Route::get('settings/mcp-grants', [SettingsMcpGrantsController::class, 'index'])->middleware('wgw.not-external');
    Route::delete('settings/mcp-grants/{clientId}', [SettingsMcpGrantsController::class, 'destroy'])
        ->where('clientId', '[A-Za-z0-9-]+')->middleware('wgw.not-external');

    Route::middleware('wgw.calendars')->group(function (): void {
        Route::post('calendars/events/import', CalendarEventImportController::class)->middleware('wgw.not-external');
        Route::get('calendars/scheduling/invitees', [CalendarSchedulingNotificationsController::class, 'invitees'])->middleware('wgw.not-external');
        Route::get('calendars/scheduling/notifications', [CalendarSchedulingNotificationsController::class, 'index']);
        Route::post('calendars/scheduling/notifications/{notificationId}/respond', [CalendarSchedulingNotificationsController::class, 'respond'])
            ->where('notificationId', '[^/]+');
        Route::delete('calendars/scheduling/notifications/{notificationId}', [CalendarSchedulingNotificationsController::class, 'destroy'])
            ->where('notificationId', '[^/]+');

        Route::get('calendars/subscriptions', [CalendarSubscriptionsController::class, 'index'])->middleware('wgw.not-external');
        Route::post('calendars/subscriptions', [CalendarSubscriptionsController::class, 'store'])->middleware('wgw.not-external');
        Route::get('calendars/subscriptions/{subscriptionId}', [CalendarSubscriptionsController::class, 'show'])
            ->where('subscriptionId', '[A-Za-z0-9-]+')->middleware('wgw.not-external');
        Route::delete('calendars/subscriptions/{subscriptionId}', [CalendarSubscriptionsController::class, 'destroy'])
            ->where('subscriptionId', '[A-Za-z0-9-]+')->middleware('wgw.not-external');
        Route::post('calendars/subscriptions/{subscriptionId}/refresh', [CalendarSubscriptionsController::class, 'refresh'])
            ->where('subscriptionId', '[A-Za-z0-9-]+')->middleware('wgw.not-external');
        Route::get('calendars/availability', [CalendarAvailabilityController::class, 'show'])->middleware('wgw.not-external');
        Route::put('calendars/availability', [CalendarAvailabilityController::class, 'update'])->middleware('wgw.not-external');
        Route::get('calendars/working-hours', [CalendarWorkingHoursController::class, 'show'])->middleware('wgw.not-external');
        Route::put('calendars/working-hours', [CalendarWorkingHoursController::class, 'update'])->middleware('wgw.not-external');
        Route::get('calendars/availability/public-link', [AvailabilityPublicLinkController::class, 'show'])->middleware('wgw.not-external');
        Route::post('calendars/availability/public-link', [AvailabilityPublicLinkController::class, 'store'])->middleware('wgw.not-external');
        Route::put('calendars/availability/public-link', [AvailabilityPublicLinkController::class, 'regenerate'])->middleware('wgw.not-external');
        Route::patch('calendars/availability/public-link', [AvailabilityPublicLinkController::class, 'update'])->middleware('wgw.not-external');
        Route::delete('calendars/availability/public-link', [AvailabilityPublicLinkController::class, 'destroy'])->middleware('wgw.not-external');
        Route::get('calendars/reply-mailbox', [CalendarReplyMailboxController::class, 'show'])->middleware('wgw.not-external');
        Route::put('calendars/reply-mailbox', [CalendarReplyMailboxController::class, 'update'])->middleware('wgw.not-external');
        Route::post('calendars/reply-mailbox/test', [CalendarReplyMailboxController::class, 'test'])->middleware('wgw.not-external');
        Route::delete('calendars/reply-mailbox', [CalendarReplyMailboxController::class, 'destroy'])->middleware('wgw.not-external');
        Route::get('calendars/{calendarId}/feed', [CalendarFeedsController::class, 'show'])
            ->where('calendarId', '[A-Za-z0-9_-]+')->middleware('wgw.not-external');
        Route::post('calendars/{calendarId}/feed', [CalendarFeedsController::class, 'store'])
            ->where('calendarId', '[A-Za-z0-9_-]+')->middleware('wgw.not-external');
        Route::delete('calendars/{calendarId}/feed', [CalendarFeedsController::class, 'destroy'])
            ->where('calendarId', '[A-Za-z0-9_-]+')->middleware('wgw.not-external');
    });

    Route::middleware('wgw.tasks')->group(function (): void {
        Route::get('tasks/capabilities', TasksCapabilitiesController::class);
        Route::get('tasks/tasklists/changes', [TaskCalendarsController::class, 'changes']);
        Route::get('tasks/tasklists', [TaskCalendarsController::class, 'index']);
        Route::post('tasks/tasklists', [TaskCalendarsController::class, 'store']);
        Route::get('tasks/tasklists/{taskListId}', [TaskCalendarsController::class, 'show'])
            ->where('taskListId', '[a-z0-9_-]+');
        Route::patch('tasks/tasklists/{taskListId}', [TaskCalendarsController::class, 'update'])
            ->where('taskListId', '[a-z0-9_-]+');
        Route::delete('tasks/tasklists/{taskListId}', [TaskCalendarsController::class, 'destroy'])
            ->where('taskListId', '[a-z0-9_-]+');
        Route::get('tasks/tasklists/{taskListId}/members', TaskListMembersController::class)
            ->where('taskListId', '[a-z0-9_-]+');
        Route::post('tasks/items/query', [TasksController::class, 'query']);
        Route::post('tasks/items/import', TaskImportController::class)->middleware('wgw.not-external');
        Route::get('tasks/items', [TasksController::class, 'index']);
        Route::post('tasks/items', [TasksController::class, 'store']);
        Route::get('tasks/items/{taskId}', [TasksController::class, 'show'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::put('tasks/items/{taskId}', [TasksController::class, 'update'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::patch('tasks/items/{taskId}', [TasksController::class, 'patch'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::delete('tasks/items/{taskId}', [TasksController::class, 'destroy'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::get('tasks/items/{taskId}/text', [TaskTextController::class, 'show'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::put('tasks/items/{taskId}/text', [TaskTextController::class, 'update'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        // Incremental collab saves (#2446).
        Route::post('tasks/items/{taskId}/text/updates', [TaskTextController::class, 'append'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
        Route::get('tasks/items/{taskId}/text/archive', [TaskTextController::class, 'archive'])
            ->where('taskId', '[A-Za-z0-9_.#:-]+');
    });

    Route::get('notes/notebooks/changes', [NotebooksController::class, 'changes']);
    Route::get('notes/notebooks', [NotebooksController::class, 'index']);
    Route::post('notes/notebooks', [NotebooksController::class, 'store']);
    Route::get('notes/notebooks/{notebookId}', [NotebooksController::class, 'show'])
        ->where('notebookId', '[A-Za-z0-9._-]+');
    Route::patch('notes/notebooks/{notebookId}', [NotebooksController::class, 'update'])
        ->where('notebookId', '[A-Za-z0-9._-]+');
    Route::delete('notes/notebooks/{notebookId}', [NotebooksController::class, 'destroy'])
        ->where('notebookId', '[A-Za-z0-9._-]+');
    Route::get('notes/items/changes', [NotesController::class, 'changes']);
    Route::get('notes/items', [NotesController::class, 'index']);
    Route::post('notes/items', [NotesController::class, 'store']);
    Route::post('notes/items/{noteId}/star', [NotesController::class, 'star'])
        ->where('noteId', '[^/]+');
    Route::delete('notes/items/{noteId}/star', [NotesController::class, 'unstar'])
        ->where('noteId', '[^/]+');
    // Incremental collab saves (#2446).
    Route::post('notes/items/{noteId}/updates', [NotesController::class, 'appendUpdate'])
        ->where('noteId', '[^/]+');
    Route::get('notes/items/{noteId}/archive', [NotesController::class, 'archive'])
        ->where('noteId', '[^/]+');
    Route::get('notes/items/{noteId}', [NotesController::class, 'show'])
        ->where('noteId', '[^/]+');
    Route::put('notes/items/{noteId}', [NotesController::class, 'putCollaboration'])
        ->where('noteId', '[^/]+');
    Route::patch('notes/items/{noteId}', [NotesController::class, 'patch'])
        ->where('noteId', '[^/]+');
    Route::delete('notes/items/{noteId}', [NotesController::class, 'destroy'])
        ->where('noteId', '[^/]+');

    // Chat channels (Epic #701, chunk B): CalDAV VJOURNAL collections with
    // chat-/dm- URI prefixes, API-only (hidden from DAV by WgwCalendarBackend).
    Route::get('chat/channels/changes', [ChatChannelsController::class, 'changes']);
    Route::get('chat/channels', [ChatChannelsController::class, 'index']);
    Route::post('chat/channels', [ChatChannelsController::class, 'store']);
    Route::get('chat/channels/{channelId}', [ChatChannelsController::class, 'show'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    Route::patch('chat/channels/{channelId}', [ChatChannelsController::class, 'update'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    Route::delete('chat/channels/{channelId}', [ChatChannelsController::class, 'destroy'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    // DM provisioning (Epic #701, chunk G): find-or-create the deterministic
    // 2-person dm- collection; DM channels are immutable via the routes above.
    // A Project collaborator opens DMs with the Team members of their Projects (#2841); the
    // repository refuses any other external account.
    Route::post('chat/dms', [ChatChannelsController::class, 'openDm']);
    Route::get('chat/dm-people', [ChatChannelsController::class, 'dmPeople']);
    // Chat messages (Epic #701, chunk C): VJOURNAL objects, ULID ids, author-only
    // edit/delete, transactional reaction toggles, sync-token changes feed.
    Route::get('chat/channels/{channelId}/messages', [ChatMessagesController::class, 'index'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    Route::post('chat/channels/{channelId}/messages', [ChatMessagesController::class, 'store'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    // Chat images (#2495): copy the caller's JMAP upload into the channel's hidden folder.
    Route::post('chat/channels/{channelId}/images', [ChatImagesController::class, 'store'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    // Chat file attachments (#1625): who can already open these Drive files. Read-only.
    Route::post('chat/channels/{channelId}/file-access', [ChatFileAccessController::class, 'show'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    Route::put('chat/channels/{channelId}/read-marker', [ChatMessagesController::class, 'putReadMarker'])
        ->where('channelId', '[A-Za-z0-9._-]+');
    Route::get('chat/messages/changes', [ChatMessagesController::class, 'changes']);
    Route::patch('chat/messages/{messageId}', [ChatMessagesController::class, 'update'])
        ->where('messageId', '[^/]+');
    Route::delete('chat/messages/{messageId}', [ChatMessagesController::class, 'destroy'])
        ->where('messageId', '[^/]+');
    Route::post('chat/messages/{messageId}/reactions', [ChatMessagesController::class, 'toggleReaction'])
        ->where('messageId', '[^/]+');
    // Outside link previews (#2492): fetched once on paste, images served from our own origin.
    Route::post('link-previews', [LinkPreviewsController::class, 'store']);
    Route::get('link-previews/images/{imageId}', [LinkPreviewsController::class, 'image'])
        ->where('imageId', '[0-9a-f]{64}');

    Route::middleware(['wgw.contacts', 'wgw.not-external'])->group(function (): void {
        Route::post('contacts/cards/import', ContactCardImportController::class);
        // Apple Contacts archive (.abbu zip): unpack, list sources, convert one source in steps.
        Route::post('contacts/imports/apple-archive', [ContactArchiveImportController::class, 'prepare']);
        Route::post('contacts/imports/apple-archive/{archiveId}/steps', [ContactArchiveImportController::class, 'step']);
        Route::delete('contacts/imports/apple-archive/{archiveId}', [ContactArchiveImportController::class, 'destroy']);
    });

    // JMAP transport envelope (RFC 8620) — deliberately outside any domain
    // feature-gate middleware: domain availability is expressed through the
    // advertised capabilities and the `using` guard (JmapCapabilitySet), so
    // disabling one domain never takes the whole envelope down.
    Route::post('jmap', [JmapApiController::class, 'handle'])->middleware('wgw.slow-log');
    Route::get('jmap/download/{accountId}/{blobId}/{name}', [JmapBlobController::class, 'download']);
    Route::post('jmap/upload/{accountId}', [JmapBlobController::class, 'upload'])->middleware('wgw.slow-log');
    // Download tickets (#1500): issue on the authenticated route; the ticket
    // URL itself is public (below) because a native download sends no header.
    Route::post('jmap/download-tickets/{accountId}', [JmapDownloadTicketController::class, 'store']);
    // Folder zip tickets (#1621): the browser saves the streamed zip natively.
    Route::post('jmap/folder-download-tickets/{accountId}', [JmapFolderDownloadTicketController::class, 'store']);
});

// JMAP event source (RFC 8620 §7.3, #1660): short-burst, its own bucket per
// browser with an account ceiling instead of the shared `wgw-api` budget.
Route::middleware(['wgw.auth', 'throttle:'.JmapPushRateLimiters::PUSH, 'wgw.role:user'])->group(function (): void {
    Route::get('jmap/events/{types}/{closeafter}/{ping}', JmapEventSourceController::class);
});

// JMAP Session for members and guests: a member gets the full Session as
// before; a guest gets its guest upload account, or 403 when its share link
// does not allow uploads (#1715).
Route::get('jmap/session', JmapSessionController::class)
    ->middleware(['wgw.auth', 'throttle:wgw-api']);

// Guest uploads (#1715): guests only, their own method list, a request
// budget per share (GuestUploadRateLimiters), and a gate on every request
// that re-checks the share before any body is read (GuestUploadGate).
Route::middleware(['wgw.auth', 'throttle:wgw-api', 'throttle:'.GuestUploadRateLimiters::UPLOAD, 'wgw.guest'])
    ->group(function (): void {
        Route::post('jmap/guest', [JmapApiController::class, 'handleGuest'])->middleware('wgw.slow-log');
        Route::post('jmap/guest/upload/{accountId}', [JmapBlobController::class, 'uploadGuest'])->middleware('wgw.slow-log');
    });

Route::middleware(['wgw.auth', 'throttle:wgw-api'])->group(function () use ($filesSession): void {
    // Download tickets by path (#1622), reachable by share-link guests.
    Route::post('files/download-tickets', [DriveDownloadTicketController::class, 'store']);
    Route::middleware($filesSession)->group(function (): void {
        Route::get('files/children', [FilesController::class, 'children']);
        Route::match(['GET', 'HEAD'], 'files/content', [FilesController::class, 'content']);
        Route::get('files/collaboration', [FilesController::class, 'showCollaboration']);
        Route::put('files/collaboration', [FilesController::class, 'updateCollaboration']);
        // Incremental collab saves (#2446): appends and old-epoch archives.
        Route::post('files/collaboration/updates', [FilesCollabLogController::class, 'append']);
        Route::get('files/collaboration/archive', [FilesCollabLogController::class, 'archive']);
        // Version history (Epic #2399). Same auth as files/collaboration so the
        // controller can answer 404, not 401/403, to viewers and guest sessions.
        Route::get('files/versions', [FileVersionsController::class, 'index']);
        Route::get('files/versions/{versionId}/content', [FileVersionsController::class, 'content'])
            ->where('versionId', '[0-9A-HJKMNP-TV-Z]{26}');
        // `wgw-versions-write`, per principal: checkpoints have their own bucket (VersionRateLimiters).
        Route::middleware('throttle:'.VersionRateLimiters::WRITE)->group(function (): void {
            Route::post('files/versions', [FileVersionsController::class, 'store']);
            Route::post('files/versions/checkpoints', [FileVersionsController::class, 'storeCheckpoints'])
                ->middleware(VersionCheckpointBodyLimit::class);
            Route::patch('files/versions/{versionId}', [FileVersionsController::class, 'update'])
                ->where('versionId', '[0-9A-HJKMNP-TV-Z]{26}');
            Route::post('files/versions/{versionId}/restore', [FileVersionsController::class, 'restore'])
                ->where('versionId', '[0-9A-HJKMNP-TV-Z]{26}');
        });
    });
});

Route::post('files/share-sessions', [DriveShareSessionsController::class, 'store']);

Route::middleware(['wgw.auth', 'throttle:wgw-api', 'wgw.role:admin', 'wgw.not-external'])->prefix('admin')->group(function (): void {
    Route::get('state', AdminStateController::class);
    Route::get('storage', AdminStorageController::class);
    Route::post('users', [AdminUsersController::class, 'store']);
    Route::patch('users/{username}', [AdminUsersController::class, 'update'])
        ->where('username', '[a-z0-9_-]+');
    Route::delete('users/{username}', [AdminUsersController::class, 'destroy'])
        ->where('username', '[a-z0-9_-]+');
    Route::post('users/{username}/mfa-resets', AdminMfaResetsController::class)
        ->where('username', '[a-z0-9_-]+');
    Route::post('groups', [AdminGroupsController::class, 'store']);
    Route::patch('groups/{groupSlug}', [AdminGroupsController::class, 'update'])
        ->where('groupSlug', '[a-z0-9_-]+');
    Route::delete('groups/{groupSlug}', [AdminGroupsController::class, 'destroy'])
        ->where('groupSlug', '[a-z0-9_-]+');
    Route::put('settings/app-url', AdminAppUrlController::class);
    Route::put('settings', AdminSettingsController::class);
    Route::get('security-policy', [AdminSecurityPolicyController::class, 'show']);
    Route::put('security-policy', [AdminSecurityPolicyController::class, 'update']);
    Route::get('security-policy/impact', [AdminSecurityPolicyController::class, 'impact']);
    Route::post('mail-delivery/test', AdminMailDeliveryTestController::class);
    Route::get('updates/state', AdminUpdateStateController::class);
    Route::get('updates/progress', AdminUpdateProgressController::class);
    Route::put('updates/channel', AdminUpdateChannelController::class);
    Route::get('updates/log', [AdminUpdateLogController::class, 'show']);
    Route::delete('updates/log', [AdminUpdateLogController::class, 'destroy']);
    Route::post('update-jobs', [AdminUpdateJobController::class, 'store']);
    Route::delete('update-jobs/{jobId}', [AdminUpdateJobController::class, 'destroy'])
        ->where('jobId', '[a-z0-9_-]+');
    Route::post('search/jobs', [AdminSearchJobController::class, 'store']);
    Route::get('search/jobs/current', [AdminSearchJobController::class, 'showCurrent']);
    Route::delete('search/jobs/{jobId}', [AdminSearchJobController::class, 'destroy'])
        ->where('jobId', '[a-z0-9_-]+');
    Route::get('backups/{name}', [AdminUpdateBackupController::class, 'show']);
    Route::delete('backups/{name}', [AdminUpdateBackupController::class, 'destroy']);
    Route::put('groups/{groupSlug}/members/{username}', [AdminGroupMemberController::class, 'store']);
    Route::delete('groups/{groupSlug}/members/{username}', [AdminGroupMemberController::class, 'destroy']);
});
