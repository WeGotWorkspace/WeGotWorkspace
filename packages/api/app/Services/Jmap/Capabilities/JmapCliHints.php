<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

/**
 * Naming hints for the `wegot` CLI, per JMAP data type. The CLI derives a
 * command for every method the session lists; a type appears here only when
 * the derived name reads badly or its default columns need choosing. Same
 * role as `x-wgw-cli` on an OpenAPI operation (#3088). The naming rules live
 * in tools/cli-names/; `pnpm run check:cli-names` checks that no two commands
 * get one name.
 *
 *   name     command group, e.g. "files nodes" for FileNode
 *   columns  default table columns
 *   hidden   plumbing, not a command (upload helpers use it)
 */
final class JmapCliHints
{
    public const URN = 'https://wegotworkspace.org/jmap/methods';

    /** @var array<string, array<string, mixed>> */
    public const TYPES = [
        'CalendarEvent' => ['name' => 'calendars events', 'columns' => ['start', 'duration', 'title', 'id']],
        'Calendar' => ['name' => 'calendars calendars', 'columns' => ['name', 'color', 'isDefault', 'id']],
        'ContactCard' => ['name' => 'contacts cards', 'columns' => ['name', 'emails', 'id']],
        'AddressBook' => ['name' => 'contacts address-books', 'columns' => ['name', 'isDefault', 'id']],
        'TaskList' => ['name' => 'tasks lists', 'columns' => ['name', 'color', 'isDefault', 'id']],
        'FileNode' => ['name' => 'files nodes', 'columns' => ['nodeType', 'name', 'size', 'modified', 'id']],
        'FileShare' => ['name' => 'files shares', 'columns' => ['path', 'kind', 'defaultAccess', 'isOwner', 'id']],
        'FileShareInvite' => ['name' => 'files share-invites'],
        'FileSharePath' => ['name' => 'files share-paths'],
        'TeamMember' => ['name' => 'teams members'],
        'Team' => ['name' => 'teams', 'columns' => ['name', 'id']],
        // TeamCandidate/get answers only what a query in the same request found (#3227).
        'TeamCandidate' => ['name' => 'teams candidates', 'columns' => ['username', 'displayName', 'email', 'isMember']],
        'Mailbox' => ['name' => 'mail mailboxes'],
        'Project' => ['name' => 'projects', 'columns' => ['name', 'teamSlug', 'isDefault', 'archived', 'id']],
        'ProjectCollaborator' => ['name' => 'projects collaborators', 'columns' => ['displayName', 'status', 'projectId', 'id']],
        'ProjectPerson' => ['name' => 'projects people', 'columns' => ['displayName', 'origin', 'id']],
        'Notification' => ['name' => 'notifications', 'columns' => ['createdAt', 'title', 'readAt', 'id']],
        'Quota' => ['name' => 'files quota', 'columns' => ['name', 'used', 'hardLimit', 'id']],
        'AppPassword' => ['name' => 'settings app-passwords', 'columns' => ['name', 'createdAt', 'lastUsedAt', 'id']],
        'Device' => ['name' => 'settings devices', 'columns' => ['label', 'lastUsedAt', 'current', 'id']],
        'McpGrant' => ['name' => 'settings mcp-grants', 'columns' => ['clientName', 'clientOrigin', 'lastUsedAt', 'id']],
        'FileVersion' => ['name' => 'files versions', 'columns' => ['effectiveTime', 'name', 'label', 'savedBy', 'id']],
        'AdminUser' => ['name' => 'admin users', 'columns' => ['username', 'displayName', 'email', 'enabled', 'isAdmin']],
        'AdminTeam' => ['name' => 'admin teams', 'columns' => ['name', 'displayName', 'projectCount']],
        // urn:wgw:jmap:admin, federation (#3232)
        'FederationProvider' => ['name' => 'admin federation provider', 'columns' => ['enabled', 'allowedOrigins', 'issuer']],
        'FederationPartner' => ['name' => 'admin federation partners', 'columns' => ['address', 'status', 'id']],
        'FederationIdentity' => ['name' => 'admin federation people', 'columns' => ['homeAddress', 'state', 'id']],
        'FederationInvitation' => ['name' => 'admin federation invitations', 'columns' => ['homeAddress', 'expiresAt', 'id']],
        'FederationClient' => ['name' => 'admin federation clients', 'columns' => ['name', 'origin', 'id']],
        'ThreadEntry' => ['name' => 'threads entries', 'columns' => ['createdAt', 'kind', 'body', 'id']],
        // Instance administration (urn:wgw:jmap:admin, #3231): admins only.
        'AdminSettings' => ['name' => 'admin settings'],
        'AdminSecurityPolicy' => ['name' => 'admin security-policy'],
        'AdminStorage' => ['name' => 'admin storage'],
        'AdminJob' => ['name' => 'admin jobs', 'columns' => ['id', 'inProgress', 'phase']],
        'AdminBackup' => ['name' => 'admin backups', 'columns' => ['name', 'sizeBytes', 'modifiedAt', 'id']],
        'AdminMailDelivery' => ['name' => 'admin mail-delivery'],
        // Read mirrors for sync; REST owns these (wgw notes, wgw chat).
        'Note' => ['hidden' => true],
        'Notebook' => ['hidden' => true],
        'ChatChannel' => ['hidden' => true],
        'ChatMessage' => ['hidden' => true],
        // Always empty: the notification inbox is the feed (#3170).
        'TaskNotification' => ['hidden' => true],
        'Blob' => ['hidden' => true],
        'BlobAssembly' => ['hidden' => true],
        'Core' => ['hidden' => true],
    ];
}
