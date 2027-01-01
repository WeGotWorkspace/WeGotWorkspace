<?php

declare(strict_types=1);

namespace App\Services\Jmap;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\Admin\AdminJmapMethods;
use App\Services\Jmap\Admin\Federation\FederationClientChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationClientGetMethod;
use App\Services\Jmap\Admin\Federation\FederationClientQueryChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationClientQueryMethod;
use App\Services\Jmap\Admin\Federation\FederationClientSetMethod;
use App\Services\Jmap\Admin\Federation\FederationIdentityChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationIdentityGetMethod;
use App\Services\Jmap\Admin\Federation\FederationIdentityQueryChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationIdentityQueryMethod;
use App\Services\Jmap\Admin\Federation\FederationIdentitySetMethod;
use App\Services\Jmap\Admin\Federation\FederationInvitationChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationInvitationGetMethod;
use App\Services\Jmap\Admin\Federation\FederationInvitationQueryChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationInvitationQueryMethod;
use App\Services\Jmap\Admin\Federation\FederationInvitationSetMethod;
use App\Services\Jmap\Admin\Federation\FederationPartnerChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationPartnerGetMethod;
use App\Services\Jmap\Admin\Federation\FederationPartnerQueryChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationPartnerQueryMethod;
use App\Services\Jmap\Admin\Federation\FederationPartnerSetMethod;
use App\Services\Jmap\Admin\Federation\FederationProviderChangesMethod;
use App\Services\Jmap\Admin\Federation\FederationProviderGetMethod;
use App\Services\Jmap\Admin\Federation\FederationProviderSetMethod;
use App\Services\Jmap\Blobs\StorageFullException;
use App\Services\Jmap\Methods\AddressBookChangesMethod;
use App\Services\Jmap\Methods\AddressBookGetMethod;
use App\Services\Jmap\Methods\AddressBookSetMethod;
use App\Services\Jmap\Methods\AdminTeamChangesMethod;
use App\Services\Jmap\Methods\AdminTeamGetMethod;
use App\Services\Jmap\Methods\AdminTeamQueryChangesMethod;
use App\Services\Jmap\Methods\AdminTeamQueryMethod;
use App\Services\Jmap\Methods\AdminTeamSetMethod;
use App\Services\Jmap\Methods\AdminUserChangesMethod;
use App\Services\Jmap\Methods\AdminUserGetMethod;
use App\Services\Jmap\Methods\AdminUserQueryChangesMethod;
use App\Services\Jmap\Methods\AdminUserQueryMethod;
use App\Services\Jmap\Methods\AdminUserSetMethod;
use App\Services\Jmap\Methods\AppPasswordChangesMethod;
use App\Services\Jmap\Methods\AppPasswordGetMethod;
use App\Services\Jmap\Methods\AppPasswordQueryChangesMethod;
use App\Services\Jmap\Methods\AppPasswordQueryMethod;
use App\Services\Jmap\Methods\AppPasswordSetMethod;
use App\Services\Jmap\Methods\AvailabilitySettingsChangesMethod;
use App\Services\Jmap\Methods\AvailabilitySettingsGetMethod;
use App\Services\Jmap\Methods\AvailabilitySettingsSetMethod;
use App\Services\Jmap\Methods\BlobAssemblyAppendMethod;
use App\Services\Jmap\Methods\BlobAssemblyFinishMethod;
use App\Services\Jmap\Methods\BlobAssemblyGetMethod;
use App\Services\Jmap\Methods\BlobAssemblySetMethod;
use App\Services\Jmap\Methods\BlobGetMethod;
use App\Services\Jmap\Methods\BlobUploadMethod;
use App\Services\Jmap\Methods\CalendarChangesMethod;
use App\Services\Jmap\Methods\CalendarEventChangesMethod;
use App\Services\Jmap\Methods\CalendarEventGetMethod;
use App\Services\Jmap\Methods\CalendarEventQueryChangesMethod;
use App\Services\Jmap\Methods\CalendarEventQueryMethod;
use App\Services\Jmap\Methods\CalendarEventSetMethod;
use App\Services\Jmap\Methods\CalendarGetMethod;
use App\Services\Jmap\Methods\CalendarInviteeGetMethod;
use App\Services\Jmap\Methods\CalendarReplyMailboxChangesMethod;
use App\Services\Jmap\Methods\CalendarReplyMailboxGetMethod;
use App\Services\Jmap\Methods\CalendarReplyMailboxSetMethod;
use App\Services\Jmap\Methods\CalendarReplyMailboxTestMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationChangesMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationGetMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationQueryChangesMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationQueryMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationRespondMethod;
use App\Services\Jmap\Methods\CalendarSchedulingNotificationSetMethod;
use App\Services\Jmap\Methods\CalendarSetMethod;
use App\Services\Jmap\Methods\CalendarSubscriptionChangesMethod;
use App\Services\Jmap\Methods\CalendarSubscriptionGetMethod;
use App\Services\Jmap\Methods\CalendarSubscriptionRefreshMethod;
use App\Services\Jmap\Methods\CalendarSubscriptionSetMethod;
use App\Services\Jmap\Methods\ChatChannelChangesMethod;
use App\Services\Jmap\Methods\ChatChannelGetMethod;
use App\Services\Jmap\Methods\ChatChannelQueryChangesMethod;
use App\Services\Jmap\Methods\ChatChannelQueryMethod;
use App\Services\Jmap\Methods\ChatChannelSetMethod;
use App\Services\Jmap\Methods\ChatMessageChangesMethod;
use App\Services\Jmap\Methods\ChatMessageGetMethod;
use App\Services\Jmap\Methods\ChatMessageQueryChangesMethod;
use App\Services\Jmap\Methods\ChatMessageQueryMethod;
use App\Services\Jmap\Methods\ChatMessageSetMethod;
use App\Services\Jmap\Methods\ContactCardChangesMethod;
use App\Services\Jmap\Methods\ContactCardGetMethod;
use App\Services\Jmap\Methods\ContactCardQueryChangesMethod;
use App\Services\Jmap\Methods\ContactCardQueryMethod;
use App\Services\Jmap\Methods\ContactCardSetMethod;
use App\Services\Jmap\Methods\CoreEchoMethod;
use App\Services\Jmap\Methods\DeviceChangesMethod;
use App\Services\Jmap\Methods\DeviceGetMethod;
use App\Services\Jmap\Methods\DeviceQueryChangesMethod;
use App\Services\Jmap\Methods\DeviceQueryMethod;
use App\Services\Jmap\Methods\DeviceSetMethod;
use App\Services\Jmap\Methods\EmailChangesMethod;
use App\Services\Jmap\Methods\EmailGetMethod;
use App\Services\Jmap\Methods\EmailQueryChangesMethod;
use App\Services\Jmap\Methods\EmailQueryMethod;
use App\Services\Jmap\Methods\EmailSetMethod;
use App\Services\Jmap\Methods\EmailSubmissionSetMethod;
use App\Services\Jmap\Methods\FileNodeChangesMethod;
use App\Services\Jmap\Methods\FileNodeCopyMethod;
use App\Services\Jmap\Methods\FileNodeGetMethod;
use App\Services\Jmap\Methods\FileNodeQueryChangesMethod;
use App\Services\Jmap\Methods\FileNodeQueryMethod;
use App\Services\Jmap\Methods\FileNodeSetMethod;
use App\Services\Jmap\Methods\FileNodeTagsMethod;
use App\Services\Jmap\Methods\FileShareByPrincipalMethod;
use App\Services\Jmap\Methods\FileShareChangesMethod;
use App\Services\Jmap\Methods\FileShareGetMethod;
use App\Services\Jmap\Methods\FileShareInviteSetMethod;
use App\Services\Jmap\Methods\FileSharePathGetMethod;
use App\Services\Jmap\Methods\FileShareQueryChangesMethod;
use App\Services\Jmap\Methods\FileShareQueryMethod;
use App\Services\Jmap\Methods\FileShareRevokePublicMethod;
use App\Services\Jmap\Methods\FileShareSearchPrincipalsMethod;
use App\Services\Jmap\Methods\FileShareSetMethod;
use App\Services\Jmap\Methods\FileVersionChangesMethod;
use App\Services\Jmap\Methods\FileVersionGetMethod;
use App\Services\Jmap\Methods\FileVersionImportCheckpointsMethod;
use App\Services\Jmap\Methods\FileVersionQueryChangesMethod;
use App\Services\Jmap\Methods\FileVersionQueryMethod;
use App\Services\Jmap\Methods\FileVersionRestoreMethod;
use App\Services\Jmap\Methods\FileVersionSetMethod;
use App\Services\Jmap\Methods\IdentityGetMethod;
use App\Services\Jmap\Methods\JmapCapabilityAliasesInterface;
use App\Services\Jmap\Methods\JmapForeignAccountMethodInterface;
use App\Services\Jmap\Methods\JmapImplicitResponsesInterface;
use App\Services\Jmap\Methods\JmapMethodInterface;
use App\Services\Jmap\Methods\MailAttachmentCopyToDriveMethod;
use App\Services\Jmap\Methods\MailboxChangesMethod;
use App\Services\Jmap\Methods\MailboxGetMethod;
use App\Services\Jmap\Methods\MailboxSetMethod;
use App\Services\Jmap\Methods\McpGrantChangesMethod;
use App\Services\Jmap\Methods\McpGrantGetMethod;
use App\Services\Jmap\Methods\McpGrantQueryChangesMethod;
use App\Services\Jmap\Methods\McpGrantQueryMethod;
use App\Services\Jmap\Methods\McpGrantSetMethod;
use App\Services\Jmap\Methods\NotebookChangesMethod;
use App\Services\Jmap\Methods\NotebookGetMethod;
use App\Services\Jmap\Methods\NotebookSetMethod;
use App\Services\Jmap\Methods\NoteChangesMethod;
use App\Services\Jmap\Methods\NoteGetMethod;
use App\Services\Jmap\Methods\NoteQueryChangesMethod;
use App\Services\Jmap\Methods\NoteQueryMethod;
use App\Services\Jmap\Methods\NoteSetMethod;
use App\Services\Jmap\Methods\NotificationChangesMethod;
use App\Services\Jmap\Methods\NotificationGetMethod;
use App\Services\Jmap\Methods\NotificationLocalAckMethod;
use App\Services\Jmap\Methods\NotificationQueryChangesMethod;
use App\Services\Jmap\Methods\NotificationQueryMethod;
use App\Services\Jmap\Methods\NotificationSetMethod;
use App\Services\Jmap\Methods\ProjectChangesMethod;
use App\Services\Jmap\Methods\ProjectCollaboratorChangesMethod;
use App\Services\Jmap\Methods\ProjectCollaboratorGetMethod;
use App\Services\Jmap\Methods\ProjectCollaboratorQueryChangesMethod;
use App\Services\Jmap\Methods\ProjectCollaboratorQueryMethod;
use App\Services\Jmap\Methods\ProjectCollaboratorSetMethod;
use App\Services\Jmap\Methods\ProjectGetMethod;
use App\Services\Jmap\Methods\ProjectPersonGetMethod;
use App\Services\Jmap\Methods\ProjectQueryChangesMethod;
use App\Services\Jmap\Methods\ProjectQueryMethod;
use App\Services\Jmap\Methods\ProjectSetMethod;
use App\Services\Jmap\Methods\QuotaChangesMethod;
use App\Services\Jmap\Methods\QuotaGetMethod;
use App\Services\Jmap\Methods\QuotaQueryChangesMethod;
use App\Services\Jmap\Methods\QuotaQueryMethod;
use App\Services\Jmap\Methods\TaskChangesMethod;
use App\Services\Jmap\Methods\TaskGetMethod;
use App\Services\Jmap\Methods\TaskListChangesMethod;
use App\Services\Jmap\Methods\TaskListGetMethod;
use App\Services\Jmap\Methods\TaskListSetMethod;
use App\Services\Jmap\Methods\TaskNotificationChangesMethod;
use App\Services\Jmap\Methods\TaskNotificationGetMethod;
use App\Services\Jmap\Methods\TaskNotificationQueryChangesMethod;
use App\Services\Jmap\Methods\TaskNotificationQueryMethod;
use App\Services\Jmap\Methods\TaskNotificationSetMethod;
use App\Services\Jmap\Methods\TaskQueryChangesMethod;
use App\Services\Jmap\Methods\TaskQueryMethod;
use App\Services\Jmap\Methods\TaskSetMethod;
use App\Services\Jmap\Methods\TeamCandidateGetMethod;
use App\Services\Jmap\Methods\TeamCandidateQueryChangesMethod;
use App\Services\Jmap\Methods\TeamCandidateQueryMethod;
use App\Services\Jmap\Methods\TeamChangesMethod;
use App\Services\Jmap\Methods\TeamGetMethod;
use App\Services\Jmap\Methods\TeamMemberGetAvailabilityMethod;
use App\Services\Jmap\Methods\TeamMemberGetMethod;
use App\Services\Jmap\Methods\TeamSetMethod;
use App\Services\Jmap\Methods\ThreadChangesMethod;
use App\Services\Jmap\Methods\ThreadEntryChangesMethod;
use App\Services\Jmap\Methods\ThreadEntryGetMethod;
use App\Services\Jmap\Methods\ThreadEntryQueryChangesMethod;
use App\Services\Jmap\Methods\ThreadEntryQueryMethod;
use App\Services\Jmap\Methods\ThreadEntrySetMethod;
use App\Services\Jmap\Methods\ThreadGetMethod;
use App\Services\Jmap\Methods\UserSettingsChangesMethod;
use App\Services\Jmap\Methods\UserSettingsGetMethod;
use App\Services\Jmap\Methods\UserSettingsSetMethod;
use App\Services\Jmap\Methods\WorkingHoursChangesMethod;
use App\Services\Jmap\Methods\WorkingHoursGetMethod;
use App\Services\Jmap\Methods\WorkingHoursSetMethod;
use App\Support\Timing\RequestTimings;
use Closure;

/**
 * JMAP method dispatcher (RFC 8620 §3.2–3.7): processes methodCalls in
 * order, resolves ResultReferences against earlier responses, validates
 * accountId against the authenticated principal, and maps every failure to
 * a method-level `error` invocation — the batch itself always succeeds.
 */
final class JmapMethodDispatcher
{
    /**
     * Registered method handlers per domain; new envelope domains append
     * their classes here (multidomain spec constraint 3: a class list beats
     * a 17-parameter constructor).
     *
     * @var list<class-string<JmapMethodInterface>>
     */
    public const METHODS = [
        CoreEchoMethod::class,
        // urn:ietf:params:jmap:calendars
        CalendarGetMethod::class,
        CalendarChangesMethod::class,
        CalendarSetMethod::class,
        CalendarEventGetMethod::class,
        CalendarEventChangesMethod::class,
        CalendarEventSetMethod::class,
        CalendarEventQueryMethod::class,
        CalendarEventQueryChangesMethod::class,
        // urn:wgw:jmap:calendar-inbox (vendor scheduling inbox, #3228)
        CalendarSchedulingNotificationGetMethod::class,
        CalendarSchedulingNotificationChangesMethod::class,
        CalendarSchedulingNotificationSetMethod::class,
        CalendarSchedulingNotificationQueryMethod::class,
        CalendarSchedulingNotificationQueryChangesMethod::class,
        CalendarSchedulingNotificationRespondMethod::class,
        // urn:wgw:jmap:calendar-settings (vendor calendar settings, #3228)
        CalendarSubscriptionGetMethod::class,
        CalendarSubscriptionChangesMethod::class,
        CalendarSubscriptionSetMethod::class,
        CalendarSubscriptionRefreshMethod::class,
        WorkingHoursGetMethod::class,
        WorkingHoursChangesMethod::class,
        WorkingHoursSetMethod::class,
        AvailabilitySettingsGetMethod::class,
        AvailabilitySettingsChangesMethod::class,
        AvailabilitySettingsSetMethod::class,
        CalendarReplyMailboxGetMethod::class,
        CalendarReplyMailboxChangesMethod::class,
        CalendarReplyMailboxSetMethod::class,
        CalendarReplyMailboxTestMethod::class,
        CalendarInviteeGetMethod::class,
        // urn:ietf:params:jmap:contacts (RFC 9610)
        AddressBookGetMethod::class,
        AddressBookChangesMethod::class,
        AddressBookSetMethod::class,
        ContactCardGetMethod::class,
        ContactCardChangesMethod::class,
        ContactCardSetMethod::class,
        ContactCardQueryMethod::class,
        ContactCardQueryChangesMethod::class,
        // urn:ietf:params:jmap:tasks (draft-ietf-jmap-tasks-07, Epic #3170).
        // TaskNotification answers empty: the notification inbox is the feed.
        TaskListGetMethod::class,
        TaskListChangesMethod::class,
        TaskListSetMethod::class,
        TaskGetMethod::class,
        TaskChangesMethod::class,
        TaskSetMethod::class,
        TaskQueryMethod::class,
        TaskQueryChangesMethod::class,
        TaskNotificationGetMethod::class,
        TaskNotificationChangesMethod::class,
        TaskNotificationSetMethod::class,
        TaskNotificationQueryMethod::class,
        TaskNotificationQueryChangesMethod::class,
        // urn:wgw:jmap:account-security (#3229): the caller's own credentials.
        AppPasswordGetMethod::class,
        AppPasswordChangesMethod::class,
        AppPasswordQueryMethod::class,
        AppPasswordQueryChangesMethod::class,
        AppPasswordSetMethod::class,
        DeviceGetMethod::class,
        DeviceChangesMethod::class,
        DeviceQueryMethod::class,
        DeviceQueryChangesMethod::class,
        DeviceSetMethod::class,
        McpGrantGetMethod::class,
        McpGrantChangesMethod::class,
        McpGrantQueryMethod::class,
        McpGrantQueryChangesMethod::class,
        McpGrantSetMethod::class,
        // urn:ietf:params:jmap:filenode (draft-ietf-jmap-filenode-14)
        FileNodeGetMethod::class,
        FileNodeChangesMethod::class,
        FileNodeSetMethod::class,
        FileNodeCopyMethod::class,
        FileNodeQueryMethod::class,
        FileNodeQueryChangesMethod::class,
        FileNodeTagsMethod::class,
        // urn:wgw:jmap:versions (vendor version history of text files, #3225)
        FileVersionGetMethod::class,
        FileVersionChangesMethod::class,
        FileVersionSetMethod::class,
        FileVersionQueryMethod::class,
        FileVersionQueryChangesMethod::class,
        FileVersionRestoreMethod::class,
        FileVersionImportCheckpointsMethod::class,
        // urn:wgw:jmap:fileshare (vendor Drive shares and invitations, #3223)
        FileShareGetMethod::class,
        FileShareChangesMethod::class,
        FileShareQueryMethod::class,
        FileShareQueryChangesMethod::class,
        FileShareSetMethod::class,
        FileShareInviteSetMethod::class,
        FileSharePathGetMethod::class,
        FileShareByPrincipalMethod::class,
        FileShareSearchPrincipalsMethod::class,
        FileShareRevokePublicMethod::class,
        // urn:ietf:params:jmap:blob (RFC 9404, #1500)
        BlobUploadMethod::class,
        BlobGetMethod::class,
        // https://wegotworkspace.org/jmap/blob-assembly (WGW extension, #1500)
        BlobAssemblySetMethod::class,
        BlobAssemblyAppendMethod::class,
        BlobAssemblyFinishMethod::class,
        BlobAssemblyGetMethod::class,
        // urn:wgw:jmap:notes (vendor VJOURNAL envelope)
        NotebookGetMethod::class,
        NotebookChangesMethod::class,
        NotebookSetMethod::class,
        NoteGetMethod::class,
        NoteChangesMethod::class,
        NoteSetMethod::class,
        NoteQueryMethod::class,
        NoteQueryChangesMethod::class,
        // urn:wgw:jmap:chat (vendor Meet chat envelope; the app writes chat
        // here too, the REST /chat writes are deprecated — meet-chat-client.md)
        ChatChannelGetMethod::class,
        ChatChannelChangesMethod::class,
        ChatChannelSetMethod::class,
        ChatChannelQueryMethod::class,
        ChatChannelQueryChangesMethod::class,
        ChatMessageGetMethod::class,
        ChatMessageChangesMethod::class,
        ChatMessageSetMethod::class,
        ChatMessageQueryMethod::class,
        ChatMessageQueryChangesMethod::class,
        // urn:wgw:jmap:threads (vendor comment threads on any subject, #3224)
        ThreadEntryGetMethod::class,
        ThreadEntryChangesMethod::class,
        ThreadEntrySetMethod::class,
        ThreadEntryQueryMethod::class,
        ThreadEntryQueryChangesMethod::class,
        // urn:wgw:jmap:projects (vendor Projects and their collaborators, #3226)
        ProjectGetMethod::class,
        ProjectChangesMethod::class,
        ProjectQueryMethod::class,
        ProjectQueryChangesMethod::class,
        ProjectSetMethod::class,
        ProjectCollaboratorGetMethod::class,
        ProjectCollaboratorChangesMethod::class,
        ProjectCollaboratorQueryMethod::class,
        ProjectCollaboratorQueryChangesMethod::class,
        ProjectCollaboratorSetMethod::class,
        ProjectPersonGetMethod::class,
        // urn:wgw:jmap:availability (vendor Team availability, #1909)
        TeamMemberGetMethod::class,
        TeamMemberGetAvailabilityMethod::class,
        // urn:wgw:jmap:teams (vendor Team rosters and member writes, #3227)
        TeamGetMethod::class,
        TeamChangesMethod::class,
        TeamSetMethod::class,
        TeamCandidateQueryMethod::class,
        TeamCandidateQueryChangesMethod::class,
        TeamCandidateGetMethod::class,
        // urn:wgw:jmap:mail (vendor; Mailboxes of the connected IMAP mailbox)
        MailboxGetMethod::class,
        // urn:ietf:params:jmap:mail (RFC 8621) on mail accounts (#401); Mailbox/get above serves both
        MailboxChangesMethod::class,
        EmailQueryMethod::class,
        EmailQueryChangesMethod::class,
        EmailGetMethod::class,
        EmailChangesMethod::class,
        ThreadGetMethod::class,
        ThreadChangesMethod::class,
        MailboxSetMethod::class,
        EmailSetMethod::class,
        // urn:ietf:params:jmap:submission (RFC 8621 §7) on mail accounts (#401)
        IdentityGetMethod::class,
        EmailSubmissionSetMethod::class,
        // WGW: an attachment saved in Drive on the server (#401)
        MailAttachmentCopyToDriveMethod::class,
        // urn:wgw:jmap:notifications (vendor suite-wide notification inbox)
        NotificationGetMethod::class,
        NotificationChangesMethod::class,
        NotificationQueryMethod::class,
        NotificationQueryChangesMethod::class,
        NotificationSetMethod::class,
        NotificationLocalAckMethod::class,
        // urn:ietf:params:jmap:quota (RFC 9425; one Drive quota per writable root)
        QuotaGetMethod::class,
        QuotaChangesMethod::class,
        QuotaQueryMethod::class,
        QuotaQueryChangesMethod::class,
        // urn:wgw:jmap:settings (vendor; the caller's own profile and settings, #3221)
        UserSettingsGetMethod::class,
        UserSettingsChangesMethod::class,
        UserSettingsSetMethod::class,
        // urn:wgw:jmap:admin (#3230): only an admin's Session has it.
        AdminUserGetMethod::class,
        AdminUserChangesMethod::class,
        AdminUserQueryMethod::class,
        AdminUserQueryChangesMethod::class,
        AdminUserSetMethod::class,
        AdminTeamGetMethod::class,
        AdminTeamChangesMethod::class,
        AdminTeamQueryMethod::class,
        AdminTeamQueryChangesMethod::class,
        AdminTeamSetMethod::class,
        // urn:wgw:jmap:admin (organization admin only): federation (#3232)
        FederationProviderGetMethod::class,
        FederationProviderChangesMethod::class,
        FederationProviderSetMethod::class,
        FederationPartnerGetMethod::class,
        FederationPartnerChangesMethod::class,
        FederationPartnerQueryMethod::class,
        FederationPartnerQueryChangesMethod::class,
        FederationPartnerSetMethod::class,
        FederationIdentityGetMethod::class,
        FederationIdentityChangesMethod::class,
        FederationIdentityQueryMethod::class,
        FederationIdentityQueryChangesMethod::class,
        FederationIdentitySetMethod::class,
        FederationInvitationGetMethod::class,
        FederationInvitationChangesMethod::class,
        FederationInvitationQueryMethod::class,
        FederationInvitationQueryChangesMethod::class,
        FederationInvitationSetMethod::class,
        FederationClientGetMethod::class,
        FederationClientChangesMethod::class,
        FederationClientQueryMethod::class,
        FederationClientQueryChangesMethod::class,
        FederationClientSetMethod::class,
        // urn:wgw:jmap:admin (instance administration, admins only)
        ...AdminJmapMethods::METHODS,
    ];

    /** @var array<string, class-string<JmapMethodInterface>> method name => handler class */
    private array $methods = [];

    /** @var array<string, JmapMethodInterface> handlers built so far, by method name */
    private array $built = [];

    /**
     * Resolved from self::METHODS by the container binding in
     * WgwServiceProvider — autowiring cannot construct a handler list.
     *
     * Handlers are built on their first call, not here: a request that only
     * needs the capability list (the session, the JMAP push check) would
     * otherwise build every handler and its services (#2243).
     *
     * @param  list<class-string<JmapMethodInterface>>  $methods
     * @param  Closure(class-string<JmapMethodInterface>): JmapMethodInterface  $build
     */
    public function __construct(
        array $methods,
        private readonly Closure $build,
        private readonly JmapRequestContext $context = new JmapRequestContext,
        private readonly RequestTimings $timings = new RequestTimings,
    ) {
        foreach ($methods as $method) {
            $this->methods[$method::name()] = $method;
        }
    }

    /**
     * Every registered method with the capability URN it needs in `using`,
     * e.g. ["CalendarEvent/get" => "urn:ietf:params:jmap:calendars"]. Read by
     * the session's method list, so clients (the CLI) learn the server's
     * methods from the server instead of keeping their own list.
     *
     * @return array<string, string>
     */
    public function methodCapabilities(): array
    {
        $out = [];
        foreach ($this->methods as $name => $method) {
            $out[$name] = $method::capability();
        }
        ksort($out);

        return $out;
    }

    /**
     * Capability URNs with at least one registered method. The supported
     * `using` set is derived from this (via JmapCapabilitySet), so route
     * wiring and capability advertisement cannot drift apart.
     *
     * @return list<string>
     */
    public function capabilityUrns(): array
    {
        $urns = [];
        foreach ($this->methods as $method) {
            $urns[$method::capability()] = true;
            if (is_subclass_of($method, JmapCapabilityAliasesInterface::class)) {
                foreach ($method::capabilityAliases() as $alias) {
                    $urns[$alias] = true;
                }
            }
        }

        return array_keys($urns);
    }

    /**
     * @param  list<string>  $using
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     * @return list<array{0: string, 1: array<string, mixed>, 2: string}>
     */
    public function dispatch(string $username, array $using, array $methodCalls): array
    {
        $responses = [];
        $this->context->setUsing($using);
        try {
            $this->dispatchCalls($username, $using, $methodCalls, $responses);
        } finally {
            $this->context->endBatch();
        }

        return $responses;
    }

    /**
     * @param  list<string>  $using
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $methodCalls
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $responses
     */
    private function dispatchCalls(string $username, array $using, array $methodCalls, array &$responses): void
    {
        foreach ($methodCalls as [$name, $args, $callId]) {
            try {
                $args = $this->resolveResultReferences($args, $responses);
            } catch (JmapMethodException $e) {
                $responses[] = ['error', $e->errorArgs(), $callId];

                continue;
            }

            $class = $this->methods[$name] ?? null;
            if ($class === null || ! self::usable($class, $using)) {
                $responses[] = ['error', ['type' => 'unknownMethod'], $callId];

                continue;
            }
            $method = $this->built[$name] ??= ($this->build)($class);

            if ($method->requiresAccountId()) {
                $accountId = $args['accountId'] ?? null;
                if (! is_string($accountId) || $accountId === '') {
                    $responses[] = ['error', ['type' => 'invalidArguments', 'description' => 'accountId is required.'], $callId];

                    continue;
                }
                if ($accountId !== $username
                    && ! ($method instanceof JmapForeignAccountMethodInterface && $method->acceptsAccount($username, $accountId))) {
                    $responses[] = ['error', ['type' => 'accountNotFound'], $callId];

                    continue;
                }
            }

            $writes = ! self::isReadOnly($name);
            if ($writes) {
                // A write reads fresh state (ifInState, oldState): never a value a read cached (#2063).
                $this->context->forget();
            }
            try {
                // Timed under the registered name only: never arguments (#2244).
                $responses[] = [$name, $this->timings->method($name, fn (): array => $method->handle($username, $args)), $callId];
                if ($method instanceof JmapImplicitResponsesInterface) {
                    foreach ($method->takeImplicitResponses() as [$implicitName, $implicitArgs]) {
                        $responses[] = [$implicitName, $implicitArgs, $callId];
                    }
                }
            } catch (JmapMethodException $e) {
                $responses[] = ['error', $e->errorArgs(), $callId];
            } catch (ApiHttpException $e) {
                $responses[] = ['error', $this->mapApiException($e), $callId];
            } catch (StorageFullException $e) {
                // A write the disk or hosting quota refused fails the whole
                // request with 507 (JmapApiController), never a serverFail
                // the client would retry forever.
                throw $e;
            } catch (\Throwable $e) {
                $responses[] = ['error', JmapSetErrors::serverFail($e), $callId];
            }
            if ($writes) {
                // A write, even a failed one, may move roots, grants or the sequence (#2063).
                $this->context->forget();
            }
        }
    }

    /**
     * The method's capability, or one of its aliases, is in `using`.
     *
     * @param  class-string<JmapMethodInterface>  $class
     * @param  list<string>  $using
     */
    private static function usable(string $class, array $using): bool
    {
        if (in_array($class::capability(), $using, true)) {
            return true;
        }
        if (is_subclass_of($class, JmapCapabilityAliasesInterface::class)) {
            return array_intersect($class::capabilityAliases(), $using) !== [];
        }

        return false;
    }

    private static function isReadOnly(string $name): bool
    {
        foreach (['/get', '/query', '/changes', '/queryChanges'] as $suffix) {
            if (str_ends_with($name, $suffix)) {
                return true;
            }
        }

        return false;
    }

    /**
     * ResultReference resolution (RFC 8620 §3.7): every `#key` argument is
     * replaced by evaluating its JSON Pointer (RFC 6901 plus the `*`
     * array-mapping extension) against the matching earlier response.
     *
     * @param  array<string, mixed>  $args
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $responses
     * @return array<string, mixed>
     */
    private function resolveResultReferences(array $args, array $responses): array
    {
        foreach (array_keys($args) as $key) {
            if (! str_starts_with($key, '#')) {
                continue;
            }

            $plainKey = substr($key, 1);
            if (array_key_exists($plainKey, $args)) {
                // §3.7: an argument present in both normal and referenced form.
                throw new JmapMethodException('invalidArguments', sprintf('Both "%s" and "%s" are present.', $plainKey, $key));
            }

            $reference = $args[$key];
            if (! is_array($reference)
                || ! is_string($reference['resultOf'] ?? null)
                || ! is_string($reference['name'] ?? null)
                || ! is_string($reference['path'] ?? null)) {
                throw new JmapMethodException('invalidResultReference', 'Malformed ResultReference object.');
            }

            $matched = null;
            foreach ($responses as [$responseName, $responseArgs, $responseCallId]) {
                if ($responseCallId === $reference['resultOf'] && $responseName === $reference['name']) {
                    $matched = $responseArgs;
                    break;
                }
            }
            if ($matched === null) {
                throw new JmapMethodException('invalidResultReference', 'No matching prior method response.');
            }

            try {
                $args[$plainKey] = $this->evaluatePointer($matched, $reference['path']);
            } catch (\OutOfBoundsException $e) {
                throw new JmapMethodException('invalidResultReference', $e->getMessage());
            }
            unset($args[$key]);
        }

        return $args;
    }

    /**
     * RFC 6901 JSON Pointer evaluation with the RFC 8620 §3.7 `*` extension
     * (map the remainder of the pointer over an array, flattening one level).
     */
    private function evaluatePointer(mixed $value, string $pointer): mixed
    {
        if ($pointer === '') {
            return $value;
        }
        if (! str_starts_with($pointer, '/')) {
            throw new \OutOfBoundsException('JSON Pointer must start with "/".');
        }

        $tokens = array_map(
            static fn (string $token): string => str_replace(['~1', '~0'], ['/', '~'], $token),
            explode('/', substr($pointer, 1)),
        );

        return $this->evaluateTokens($value, $tokens);
    }

    /**
     * @param  list<string>  $tokens
     */
    private function evaluateTokens(mixed $value, array $tokens): mixed
    {
        if ($tokens === []) {
            return $value;
        }

        $token = array_shift($tokens);

        if (is_array($value) && array_is_list($value)) {
            if ($token === '*') {
                $result = [];
                foreach ($value as $item) {
                    $resolved = $this->evaluateTokens($item, $tokens);
                    if (is_array($resolved) && array_is_list($resolved)) {
                        foreach ($resolved as $entry) {
                            $result[] = $entry;
                        }
                    } else {
                        $result[] = $resolved;
                    }
                }

                return $result;
            }
            if (! ctype_digit($token) || (int) $token >= count($value)) {
                throw new \OutOfBoundsException(sprintf('Pointer token "%s" does not resolve.', $token));
            }

            return $this->evaluateTokens($value[(int) $token], $tokens);
        }

        if (is_array($value) && array_key_exists($token, $value)) {
            return $this->evaluateTokens($value[$token], $tokens);
        }

        throw new \OutOfBoundsException(sprintf('Pointer token "%s" does not resolve.', $token));
    }

    /**
     * Maps service-layer HTTP exceptions to the RFC 8620 §3.6.2 method-error
     * vocabulary (spec §7): recognized codes pass through, everything else
     * degrades by HTTP status.
     *
     * @return array<string, mixed>
     */
    private function mapApiException(ApiHttpException $e): array
    {
        $type = match ($e->errorCode()) {
            'cannotCalculateChanges' => 'cannotCalculateChanges',
            'stateMismatch' => 'stateMismatch',
            'forbidden' => 'forbidden',
            default => match (true) {
                $e->getStatusCode() === 403 => 'forbidden',
                $e->getStatusCode() >= 400 && $e->getStatusCode() < 500 => 'invalidArguments',
                default => 'serverFail',
            },
        };

        return ['type' => $type, 'description' => $e->getMessage()];
    }
}
