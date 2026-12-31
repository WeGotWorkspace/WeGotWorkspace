<?php

declare(strict_types=1);

namespace App\Services\Jmap;

use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Blobs\JmapBlobLimits;
use App\Services\Projects\ProjectService;
use App\Services\Teams\TeamMemberDirectory;
use App\Services\Threads\ThreadEntryJournal;
use App\Services\Threads\ThreadRepository;
use App\Services\Versions\VersionLimits;

/**
 * JMAP capability URNs, advertised limits, and the session state constant
 * shared by the Session resource (RFC 8620 §2) and the /jmap batch endpoint.
 */
final class JmapCapabilities
{
    public const CORE = 'urn:ietf:params:jmap:core';

    /** The longest window CalendarEvent/query expands (draft-ietf-jmap-calendars). */
    public const MAX_EXPANDED_QUERY_DURATION = 'P1Y';

    public const CALENDARS = 'urn:ietf:params:jmap:calendars';

    public const CONTACTS = 'urn:ietf:params:jmap:contacts';

    /** draft-ietf-jmap-tasks-07 (Epic #3170): TaskList, Task and an empty TaskNotification. */
    public const TASKS = 'urn:ietf:params:jmap:tasks';

    public const FILENODE = 'urn:ietf:params:jmap:filenode';

    /** RFC 9404 blob management (Blob/upload, Blob/get; no lookups, no digests). */
    public const BLOB = 'urn:ietf:params:jmap:blob';

    /** RFC 9425 quotas (one Drive quota per writable root). */
    public const QUOTA = 'urn:ietf:params:jmap:quota';

    /**
     * WGW extension (#1500): assemble one blob from parts in bounded steps,
     * because RFC 9404 Blob/upload creates an immutable blob in one call.
     */
    public const BLOB_ASSEMBLY = 'https://wegotworkspace.org/jmap/blob-assembly';

    /**
     * WGW extension to draft-ietf-jmap-filenode-14 (#1500): the
     * `expectedBlobId` update property and the `versionMismatch` SetError.
     */
    public const FILENODE_VERSION_CHECK = 'https://wegotworkspace.org/jmap/filenode-version-check';

    /**
     * WGW extension to draft-ietf-jmap-filenode-14: `modified` on a
     * FileNode/set create or update becomes the file's modification time.
     */
    public const FILENODE_CLIENT_MODIFIED = 'https://wegotworkspace.org/jmap/filenode-client-modified';

    /**
     * WGW extension to draft-ietf-jmap-filenode-14 (#2063): the FileNode
     * property `shareFlags` { hasShares, hasPublicShare, hasTeamShare } with
     * the caller's own shares on the node.
     */
    public const FILENODE_SHARE_FLAGS = 'https://wegotworkspace.org/jmap/filenode-share-flags';

    /**
     * WGW extension to draft-ietf-jmap-filenode-14 (#2063): the FileNode/query
     * arguments `idAfter` (node id keyset) and `asOfState` (nodes that existed at
     * a state), and the FileNode property `path` (the node's virtual path), so a
     * client can page the whole visible tree in a few chained requests.
     */
    public const FILENODE_TREE = 'https://wegotworkspace.org/jmap/filenode-tree';

    /**
     * WGW extension to draft-ietf-jmap-filenode-14 (#3222): the per-user FileNode
     * property `isStarred`, set with FileNode/set and matched by the FileNode/query
     * filter condition `isStarred`. Replaces the REST `files/star` and `files/starred`.
     */
    public const FILENODE_STARS = 'https://wegotworkspace.org/jmap/filenode-stars';

    /**
     * WGW extension (#3222): the account capability carries the Drive context of the
     * signed-in user (`name`, `role`, `roots`), so the client reads it from the Session
     * instead of the REST `files/context`.
     */
    public const DRIVE_CONTEXT = 'https://wegotworkspace.org/jmap/drive-context';

    /**
     * The contract with the native client WeGotDrive, with its version ({@see NativeContract}).
     */
    public const NATIVE_CLIENT = 'https://wegotworkspace.org/jmap/native-client';

    /**
     * Vendor version history of text files (#3225): FileVersion get, query,
     * changes, queryChanges, set, restore and importCheckpoints. There is no
     * IETF type for it.
     */
    public const VERSIONS = 'urn:wgw:jmap:versions';

    /**
     * Vendor Notes envelope over CalDAV VJOURNAL. There is no IETF Notes
     * datatype — do not advertise urn:ietf:params:jmap:notes.
     */
    public const NOTES = 'urn:wgw:jmap:notes';

    /**
     * Vendor Meet chat envelope over the same CalDAV VJOURNAL machinery
     * (chat-/dm- collections). Like notes: no IETF datatype, vendor URN only.
     */
    public const CHAT = 'urn:wgw:jmap:chat';

    /**
     * Vendor comment threads (#3224): one ThreadEntry type for every subject
     * (Docs files, tasks), over the Docs thread pools and the shared thread
     * service. No IETF datatype, vendor URN only.
     */
    public const THREADS = 'urn:wgw:jmap:threads';

    /**
     * Vendor Team availability (#1909): TeamMember/get and
     * TeamMember/getAvailability, computed on request. Close to the standard
     * Principal/getAvailability so a later move is a rename.
     */
    public const AVAILABILITY = 'urn:wgw:jmap:availability';

    /**
     * Vendor profile and account settings (#3221): one `UserSettings` object per user (id
     * `singleton`), with get, changes and set. Replaces `GET /settings/state` and
     * `PUT /settings/profile`, so the push type `UserSettings` wakes a tab instead of a timer.
     */
    public const SETTINGS = 'urn:wgw:jmap:settings';

    /**
     * Vendor calendar scheduling inbox (#3228): the iTIP invitations delivered to
     * the user's RFC 6638 inbox, as `CalendarSchedulingNotification` objects. Close
     * to the draft's CalendarEventNotification, which reports changes by sharees
     * instead of iTIP messages, so it keeps its own name. Guests have it.
     */
    public const CALENDAR_INBOX = 'urn:wgw:jmap:calendar-inbox';

    /**
     * Vendor calendar settings of the user (#3228): `CalendarSubscription`,
     * the singletons `WorkingHours`, `AvailabilitySettings` and
     * `CalendarReplyMailbox`, and the `CalendarInvitee` directory. Guests do not
     * have it. Public availability links and feeds stay HTTP.
     */
    public const CALENDAR_SETTINGS = 'urn:wgw:jmap:calendar-settings';

    /**
     * Vendor Teams (#3227): `Team` (name and members; get, changes, set) and
     * `TeamCandidate` (the users a team admin may add; query, get). Admin-side
     * Team management (create, rename, delete) is not part of it.
     */
    public const TEAMS = 'urn:wgw:jmap:teams';

    /**
     * Vendor mail over the user's connected IMAP mailbox: Mailbox/get only, with
     * RFC 8621 Mailbox objects (a subset of their properties). Not
     * urn:ietf:params:jmap:mail until Email, Thread and the counts exist, so a
     * standard client never meets a half mail capability; the move is a rename.
     */
    public const MAIL = 'urn:wgw:jmap:mail';

    /**
     * Vendor Projects of the caller's Teams (#3226, Epic #3216): Project, its
     * collaborators from outside (ProjectCollaborator) and the people a picker
     * inside a Project offers (ProjectPerson). No IETF datatype exists.
     */
    public const PROJECTS = 'urn:wgw:jmap:projects';

    /**
     * RFC 8621 mail over the user's own IMAP account (#401). Advertised only
     * on the mail accounts of the Session (`mail-…`), never on the username
     * account, which keeps the vendor {@see MAIL} for the reply mailbox.
     */
    public const MAIL_IETF = 'urn:ietf:params:jmap:mail';

    /** RFC 8621 §7 submission (Identity, EmailSubmission) on the mail accounts. */
    public const SUBMISSION = 'urn:ietf:params:jmap:submission';

    /**
     * WGW account capability on mail accounts (#401): which mailbox this is
     * (personal or the Team's), its sender, and whether it needs attention.
     */
    public const MAIL_ACCOUNT = 'https://wegotworkspace.org/jmap/mail-account';

    /** Capabilities only the mail accounts carry. */
    public const MAIL_ACCOUNT_URNS = [self::MAIL_IETF, self::SUBMISSION, self::MAIL_ACCOUNT];

    /**
     * Vendor account security (#3229): the caller's own app passwords
     * (AppPassword), signed-in native devices (Device) and AI assistant
     * grants (McpGrant). Sign-in, token issue and the password check stay HTTP;
     * these are the lists the security settings read and revoke from.
     */
    public const ACCOUNT_SECURITY = 'urn:wgw:jmap:account-security';

    /**
     * Vendor Drive sharing (#3223): FileShare (the caller's own shares and the
     * shares granted to them), FileShareInvite (email invitations) and
     * FileSharePath (the share dialog of one path). No IETF datatype covers
     * Drive shares; JMAP Sharing (RFC 9670) shares collections, not paths.
     */
    public const FILESHARE = 'urn:wgw:jmap:fileshare';

    /**
     * Vendor suite-wide notification inbox (the bell): Notification/get,
     * changes, query, queryChanges and set (read, unread, dismiss), plus
     * Notification/localAck, which tells the push sweep a visible window
     * showed rows and changes no state. Not TaskNotification: that standard
     * type describes task changes only (docs/architecture/notifications.md, "JMAP").
     */
    public const NOTIFICATIONS = 'urn:wgw:jmap:notifications';

    /**
     * Vendor admin capability: the organization admin's view of the site (#3230 users and
     * Teams; #3231 settings; #3232 federation). Only an admin's Session has it
     * ({@see AdminJmapGate}).
     */
    public const ADMIN = 'urn:wgw:jmap:admin';

    /**
     * Session document version, used as the prefix of the derived session
     * state (JmapCapabilitySet::sessionState()). The full state is this
     * constant plus a digest of the enabled capability URNs, so a feature
     * gate toggling a domain on/off is an observable session change
     * (RFC 8620 §2). Bump the version when the document shape itself changes.
     */
    public const SESSION_STATE = 'wgw-jmap-1';

    public const MAX_CALLS_IN_REQUEST = 32;

    /**
     * One number for every /get, advertised as maxObjectsInGet. It stays 500
     * because a full-property worst case does not fit 128 MB at 1000: notes
     * (bodies up to 2_097_152 bytes) and calendar events (524_288) are kept
     * whole in the method's list, chat bodies (65_536) are 64 MB of text before
     * the JSON copy, and ids: null still loads every row of a collection first.
     */
    public const MAX_OBJECTS_IN_GET = 500;

    public const MAX_OBJECTS_IN_SET = 200;

    /**
     * RFC 8620 §2 core capability object.
     *
     * @return array<string, mixed>
     */
    public static function coreCapability(?string $postMaxSize = null): array
    {
        return [
            // Enforced by POST /jmap/upload: the smaller of the config value
            // and post_max_size (JmapBlobLimits). Limits outside PHP are
            // handled by the client adapting its part size.
            'maxSizeUpload' => JmapBlobLimits::maxSizeUpload($postMaxSize),
            'maxConcurrentUpload' => 4,
            'maxSizeRequest' => JmapBlobLimits::maxSizeRequest($postMaxSize),
            'maxConcurrentRequests' => 4,
            'maxCallsInRequest' => self::MAX_CALLS_IN_REQUEST,
            'maxObjectsInGet' => self::MAX_OBJECTS_IN_GET,
            'maxObjectsInSet' => self::MAX_OBJECTS_IN_SET,
            'collationAlgorithms' => ['i;unicode-casemap'],
        ];
    }

    /**
     * draft-ietf-jmap-calendars-27 §1.5.1 account-level capability object.
     * The session-level value for the calendars URN is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function calendarsAccountCapability(): array
    {
        return [
            // Storage keys each VEVENT object to exactly one calendar.
            'maxCalendarsPerEvent' => 1,
            'minDateTime' => '1970-01-01T00:00:00Z',
            'maxDateTime' => '2100-01-01T00:00:00Z',
            'maxExpandedQueryDuration' => self::MAX_EXPANDED_QUERY_DURATION,
            'maxParticipantsPerEvent' => null,
            'mayCreateCalendar' => true,
        ];
    }

    /**
     * draft-ietf-jmap-tasks-07 §1.5.1 account-level capability object. The
     * session-level value for the tasks URN is the empty object. The date
     * bounds are Calendar's: both live in the same CalDAV store.
     *
     * @return array<string, mixed>
     */
    public static function tasksAccountCapability(bool $mayCreateTaskList): array
    {
        return [
            // Storage keys each VTODO object to exactly one CalDAV collection.
            'maxTaskListsPerTask' => 1,
            'minDateTime' => '1970-01-01T00:00:00Z',
            'maxDateTime' => '2100-01-01T00:00:00Z',
            'maxExpandedQueryDuration' => self::MAX_EXPANDED_QUERY_DURATION,
            // An invited guest has no lists of their own (Epic #2840).
            'mayCreateTaskList' => $mayCreateTaskList,
        ];
    }

    /**
     * RFC 9610 §1.3 account-level capability object. The session-level value
     * for the contacts URN is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function contactsAccountCapability(): array
    {
        return [
            // Storage keys each card to exactly one address book.
            'maxAddressBooksPerCard' => 1,
            'mayCreateAddressBook' => false,
        ];
    }

    /**
     * draft-ietf-jmap-filenode-14 §2.1 account-level capability object. The
     * session-level value for the filenode URN is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function filenodeAccountCapability(): array
    {
        return [
            'maxFileNodeDepth' => null,
            'maxSizeFileNodeName' => 255,
            // Matches DriveService::validateItemName; "." and ".." are also
            // rejected via forbiddenNodeNames.
            'forbiddenNameChars' => "/\\\0",
            'forbiddenNodeNames' => ['.', '..'],
            'fileNodeQuerySortOptions' => ['name', 'nodeType', 'id'],
            // Roots are fixed (the personal home + member group trees).
            'mayCreateTopLevelFileNode' => false,
            'webTrashUrl' => null,
            // Backing filesystems are case-sensitive in production (Linux);
            // compareCaseInsensitively is honoured per request.
            'caseInsensitiveNames' => false,
            'webUrlTemplate' => null,
            // Clients use FileNode/set + blob upload (roadmap non-goal).
            'webWriteUrlTemplate' => null,
        ];
    }

    /**
     * Vendor Projects account-level capability (#3226). Session-level value is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function projectsAccountCapability(): array
    {
        return [
            'maxNameLength' => ProjectService::NAME_MAX_LENGTH,
        ];
    }

    /**
     * Vendor notes account-level capability. Session-level value is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function notesAccountCapability(): array
    {
        return [
            'maxNotebooksPerNote' => 1,
            'mayCreateNotebook' => true,
        ];
    }

    /**
     * Vendor chat account-level capability. Session-level value is the empty
     * object. ChatChannel/set and ChatMessage/set carry every chat write; the
     * REST /chat writes are deprecated.
     *
     * @return array<string, mixed>
     */
    public static function chatAccountCapability(): array
    {
        return [
            'maxChannelsPerMessage' => 1,
            'mayCreateChannel' => true,
        ];
    }

    /**
     * Vendor threads account-level capability (#3224). Session-level value is
     * the empty object.
     *
     * @param  list<string>  $subjectTypes
     * @return array{subjectTypes: list<string>, maxEntriesPerThread: int, maxBodySize: int}
     */
    public static function threadsAccountCapability(array $subjectTypes): array
    {
        return [
            'subjectTypes' => $subjectTypes,
            'maxEntriesPerThread' => ThreadRepository::MAX_ENTRIES,
            'maxBodySize' => ThreadEntryJournal::MAX_BODY_BYTES,
        ];
    }

    /**
     * The RFC 8621 §1.3.1 account fields that apply to read-only Mailboxes.
     *
     * @return array{maxMailboxDepth: null, maxSizeMailboxName: int, mayCreateTopLevelMailbox: bool}
     */
    public static function mailAccountCapability(): array
    {
        return [
            'maxMailboxDepth' => null,
            'maxSizeMailboxName' => 255,
            'mayCreateTopLevelMailbox' => false,
        ];
    }

    /**
     * RFC 8621 §1.3.1 account capability of a mail account (#401). An IMAP
     * message lives in exactly one folder.
     *
     * @return array<string, mixed>
     */
    public static function mailIetfAccountCapability(): array
    {
        return [
            'maxMailboxesPerEmail' => 1,
            'maxMailboxDepth' => null,
            'maxSizeMailboxName' => 255,
            'maxSizeAttachmentsPerEmail' => 26_214_400,
            'emailQuerySortOptions' => ['receivedAt'],
            'mayCreateTopLevelMailbox' => true,
        ];
    }

    /**
     * Limits of TeamMember/getAvailability; a larger request is
     * `invalidArguments` before any read.
     *
     * `pushType` (#2520) tells the client this server rings that push type, so it can leave
     * the backup timer to push; an older server lacks it and the client keeps polling.
     *
     * @return array{maxIdsPerCall: int, maxWeeksPerCall: int, maxPersonWeeksPerCall: int, pushType: string}
     */
    public static function availabilityAccountCapability(): array
    {
        return [
            'maxIdsPerCall' => 50,
            'maxWeeksPerCall' => 54,
            'maxPersonWeeksPerCall' => 540,
            'pushType' => 'TeamAvailability',
        ];
    }

    /**
     * The scheduling inbox account capability: the push type the server rings
     * when the inbox may have changed (#3228).
     *
     * @return array{pushTypes: list<string>}
     */
    public static function calendarInboxAccountCapability(): array
    {
        return ['pushTypes' => ['CalendarSchedulingNotification']];
    }

    /**
     * The calendar settings account capability (#3228). `singletonId` is the id
     * of the one `WorkingHours`, `AvailabilitySettings` and
     * `CalendarReplyMailbox` object.
     *
     * @return array{pushTypes: list<string>, singletonId: string}
     */
    public static function calendarSettingsAccountCapability(): array
    {
        return [
            'pushTypes' => ['CalendarSubscription', 'WorkingHours', 'AvailabilitySettings', 'CalendarReplyMailbox'],
            'singletonId' => 'singleton',
        ];
    }

    /**
     * urn:wgw:jmap:teams account-level capability object (#3227). `pushType`
     * names the push type that rings when a Team the user is in changes.
     *
     * @return array{maxCandidatesPerQuery: int, minCandidateTextLength: int, pushType: string}
     */
    public static function teamsAccountCapability(): array
    {
        return [
            'maxCandidatesPerQuery' => TeamMemberDirectory::CANDIDATE_LIMIT,
            'minCandidateTextLength' => TeamMemberDirectory::CANDIDATE_MIN_QUERY,
            'pushType' => 'Team',
        ];
    }

    /**
     * Account value of urn:wgw:jmap:versions: the bounds of one
     * FileVersion/importCheckpoints call.
     *
     * @return array<string, int>
     */
    public static function versionsAccountCapability(): array
    {
        return [
            'maxCheckpointsPerImport' => VersionLimits::CHECKPOINT_MAX_PER_REQUEST,
            'maxImportBytes' => VersionLimits::CHECKPOINT_MAX_BODY_BYTES,
        ];
    }

    /**
     * RFC 9404 §3.1 account-level capability object. The session-level value
     * is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function blobAccountCapability(): array
    {
        return [
            'maxSizeBlobSet' => JmapBlobLimits::maxSizeBlobSet(),
            // Within the step budget, raised to the RFC floor of 64
            // (documented deviation: Blob/upload refuses the excess up front).
            'maxDataSources' => JmapBlobLimits::maxDataSources(),
            'supportedTypeNames' => [],
            'supportedDigestAlgorithms' => [],
        ];
    }

    /**
     * Blob assembly extension account-level capability. The session-level
     * value is the empty object.
     *
     * @return array<string, mixed>
     */
    public static function blobAssemblyAccountCapability(): array
    {
        return [
            'maxSizeAssembly' => JmapBlobLimits::maxSizeBlobSet(),
            // Octets one append or finish call may process; the client plans
            // its steps (and its part size) from this.
            'stepBudgetBytes' => JmapBlobLimits::stepBudgetBytes(),
            'assemblyTtlSeconds' => JmapBlobLimits::assemblyTtlSeconds(),
        ];
    }
}
