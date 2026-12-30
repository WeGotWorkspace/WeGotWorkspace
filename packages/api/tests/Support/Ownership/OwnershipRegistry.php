<?php

declare(strict_types=1);

namespace Tests\Support\Ownership;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Services\Jmap\Methods\JmapMethodInterface;
use Tests\Support\OpenApiContract;

/**
 * Every REST operation and JMAP method is either covered by an OwnershipSuite,
 * exempt with a reason, or pending for a named plan chunk. The coverage guard
 * (tests/Architecture/OwnershipMatrixCoverageTest.php) enforces that.
 *
 * Pending lists live in one method per chunk so parallel chunks do not edit
 * the same lines. A chunk removes its own entries as its suite covers them.
 */
final class OwnershipRegistry
{
    public const SUITE_NAMESPACE = 'Tests\\Feature\\Ownership\\';

    public static function jmapKey(string $methodName): string
    {
        return 'JMAP '.$methodName;
    }

    /**
     * @return list<string> REST keys ("GET /me") followed by JMAP keys ("JMAP Note/get")
     */
    public static function allOperations(): array
    {
        $jmap = [];
        foreach (JmapMethodDispatcher::METHODS as $class) {
            /** @var JmapMethodInterface $method */
            $method = app()->make($class);
            $jmap[] = self::jmapKey($method->name());
        }
        sort($jmap);

        return array_merge(OpenApiContract::documentedApiOperations(), $jmap);
    }

    /**
     * @return list<class-string<OwnershipSuite>>
     */
    public static function suites(): array
    {
        $dir = dirname(__DIR__, 2).'/Feature/Ownership';
        $suites = [];
        foreach (glob($dir.'/*.php') ?: [] as $file) {
            $class = self::SUITE_NAMESPACE.basename($file, '.php');
            if (class_exists($class) && is_subclass_of($class, OwnershipSuite::class)) {
                $suites[] = $class;
            }
        }
        sort($suites);

        return $suites;
    }

    /**
     * An operation counts as covered only through rows for a signed-in actor
     * (member or admin). Anonymous and guest rows prove the role gate, not
     * ownership, so cross-cutting suites may add them for any operation.
     *
     * @return array<string, list<class-string<OwnershipSuite>>> operation => suites that declare signed-in rows for it
     */
    public static function coveredOperations(): array
    {
        $covered = [];
        foreach (self::suites() as $suite) {
            foreach ($suite::ownershipCases() as $case) {
                if (! in_array($case->actor, Actor::signedIn(), true)) {
                    continue;
                }
                $covered[$case->operation] ??= [];
                if (! in_array($suite, $covered[$case->operation], true)) {
                    $covered[$case->operation][] = $suite;
                }
            }
        }
        ksort($covered);

        return $covered;
    }

    /**
     * @return array<string, array{reason: ExemptionReason, why: string}>
     */
    public static function exemptions(): array
    {
        $exempt = [];
        foreach (self::adminTargetOperations() as $operation) {
            $exempt[$operation] = [
                'reason' => ExemptionReason::AdminTarget,
                'why' => 'Admin endpoint that acts on other principals or the instance by design.',
            ];
        }
        foreach ([
            'GET /teams/{teamSlug}/mail/account',
            'PUT /teams/{teamSlug}/mail/account',
            'POST /teams/{teamSlug}/mail/account/test',
            'POST /teams/{teamSlug}/mail/account/discover',
            'PUT /teams/{teamSlug}/mail/account/drive-folder',
            'DELETE /teams/{teamSlug}/mail/account',
        ] as $operation) {
            $exempt[$operation] = [
                'reason' => ExemptionReason::TeamRole,
                'why' => "The Team's mail account (#401): team admins of the Team in the path only; anyone else gets the 404 of an unknown Team (MailAccountApiTest::test_only_a_team_admin_of_that_team_manages_its_account).",
            ];
        }
        foreach ([
            'Project/get',
            'Project/changes',
            'Project/query',
            'Project/queryChanges',
            'Project/set',
            'ProjectCollaborator/get',
            'ProjectCollaborator/changes',
            'ProjectCollaborator/query',
            'ProjectCollaborator/queryChanges',
            'ProjectCollaborator/set',
            'ProjectPerson/get',
        ] as $method) {
            $exempt[self::jmapKey($method)] = [
                'reason' => ExemptionReason::TeamRole,
                'why' => 'Projects of the caller\'s Teams (#817, over JMAP since #3226): reads need membership of the owning Team (Project reads and its people list also a collaborator of that Project, #2841), writes (collaborators from outside included, #2841) the team-admin role for it; anyone else gets the notFound of an unknown Project or Team (JmapProjectAccessMatrixTest).',
            ];
        }

        $noObject = [
            'GET /health' => 'Liveness probe.',
            'GET /capabilities' => 'Static instance capabilities.',
            'GET /native/discovery' => 'Static instance document, read before sign-in.',
            'POST /native/tokens' => 'Tokens for whoever holds the code and its PKCE verifier, or the refresh token (NativeSignInTest).',
            'POST /native/tokens/revocations' => 'Signs out the device whose refresh token is presented (NativeSignInTest).',
            'POST /csp-reports' => 'Browser CSP report sink.',
            'GET /.well-known/jwks.json' => 'Public signing keys.',
            'GET /oidc/callback' => 'Pre-auth redirect URI; the flow is bound to the browser by its own cookie and holds no user data.',
            'GET /installer/bootstrap' => 'Pre-install wizard state, guarded by the installer session.',
            'POST /installer/action' => 'Pre-install wizard action, guarded by the installer session.',
            'GET /dav/capabilities' => 'Static DAV capabilities.',
            'GET /notifications/push/vapid-public-key' => 'Public VAPID key.',
            'GET /jmap/events/{types}/{closeafter}/{ping}' => 'Event-source stub; path params are ignored.',
            'POST /auth/token' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/refresh' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/fork' => 'Proves identity, not object access: forks the caller\'s own refresh cookie into a new session.',
            'POST /auth/revoke' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/guest-invitations/accept' => 'Proves identity by the invitation token; the grant is the invited one (GuestDocumentInviteTest).',
            'POST /auth/guest-sessions' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/guest-sign-in-links' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/password-resets' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/password-resets/{token}' => 'Proves identity, not object access (spec non-goal).',
            'POST /auth/mfa-challenges/{challenge}/verification' => 'Second sign-in step: proves identity; the challenge id is a single-use secret bound to one user and client (MfaLoginTest::test_challenge_client_is_enforced).',
            'POST /auth/mfa-challenges/{challenge}/replacement' => 'Second sign-in step after a recovery code: proves identity (MfaLoginTest::test_replacement_stores_the_new_secret_and_ends_every_session).',
            'POST /auth/mfa-challenges/{challenge}/setup' => 'Second sign-in step the admin policy asks for: turns on two-factor for the challenge\'s own user (TwoFactorPolicySignInTest::test_confirming_a_code_turns_it_on_and_signs_in_with_recovery_codes).',
            'POST /auth/mfa-challenges/{challenge}/skip' => 'Second sign-in step before the policy deadline: signs in the challenge\'s own user (TwoFactorPolicySignInTest::test_a_setup_challenge_only_works_for_its_own_client).',
            self::jmapKey('Core/echo') => 'Echoes its own arguments.',
            self::jmapKey('TeamCandidate/queryChanges') => 'Always cannotCalculateChanges before reading anything (#3227); TeamCandidate/query holds the Team check (TeamsJmapOwnershipTest).',
            'GET /link-previews/images/{imageId}' => 'Outside link preview images are public web content shared instance-wide by design (#2492): any signed-in user reads one by the SHA-256 of its bytes; the id is looked up in the table before any path is built (LinkPreviewsApiTest).',
        ];
        foreach ($noObject as $operation => $why) {
            $exempt[$operation] = ['reason' => ExemptionReason::NoObject, 'why' => $why];
        }

        $selfOnly = [
            'GET /me' => 'Returns the caller principal.',
            'GET /files/context' => 'Returns the caller drive context.',
            'JMAP UserSettings/get' => "Returns only the caller's own singleton; another accountId is accountNotFound (SettingsProfileTest::test_another_users_account_is_not_found_for_get_changes_and_set, AccountOwnershipTest::test_user_settings_of_another_account_are_not_found).",
            'JMAP UserSettings/changes' => "Compares the caller's own singleton only; another accountId is accountNotFound (SettingsProfileTest::test_another_users_account_is_not_found_for_get_changes_and_set).",
            'JMAP UserSettings/set' => "Updates the caller's own singleton only; another accountId is accountNotFound and a username in the patch is invalidProperties (AccountOwnershipTest::test_user_settings_set_cannot_reach_another_account).",
            'POST /settings/totp' => 'Starts a setup for the caller only; the username comes from the token (MfaSettingsTest).',
            'DELETE /settings/totp' => "Turns off the caller's own two-factor only, with their current code (MfaSettingsTest::test_disable_needs_a_current_code).",
            'POST /settings/totp/confirmation' => "Confirms the caller's own setup only (MfaSettingsTest).",
            'POST /settings/totp/recovery-codes' => "Replaces the caller's own recovery codes only (MfaSettingsTest::test_new_recovery_codes_replace_the_old_set).",
            'GET /jmap/session' => 'Returns the caller JMAP session.',
            'GET /chat/dm-people' => 'Lists only the people the caller may message: their own Team members, or for a Project collaborator the members of the Teams behind their Projects (ProjectCollaboratorDirectMessagesTest).',
            'GET /calendars/availability/public-link' => "Returns only the caller's own link row, keyed by their principal (AvailabilityPublicLinkTest::test_people_have_their_own_link).",
            'POST /calendars/availability/public-link' => "Creates or returns only the caller's own link row; never rotates a live token (AvailabilityPublicLinkTest::test_turning_on_twice_returns_the_same_link).",
            'PUT /calendars/availability/public-link' => "Replaces only the caller's own token; the old one is gone at once (AvailabilityPublicLinkTest::test_regenerate_ends_old_url).",
            'PATCH /calendars/availability/public-link' => "Changes only the caller's own link row (AvailabilityPublicLinkTest::test_busy_only_can_be_turned_off_and_back_on).",
            'DELETE /calendars/availability/public-link' => "Deletes only the caller's own link row (AvailabilityPublicLinkTest::test_turning_off_ends_the_url_and_is_idempotent).",
            'JMAP WorkingHours/get' => "Returns only the caller's own working-hours singleton, keyed by their principal; another accountId is accountNotFound (WorkingHoursTest::test_people_have_their_own_working_hours, JmapCalendarExtrasTest::test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state).",
            'JMAP WorkingHours/changes' => "Reports only the caller's own settings state; another user's save does not move it (JmapCalendarExtrasTest::test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state).",
            'JMAP WorkingHours/set' => "Writes only the caller's own working-hours row; any id but singleton is notFound, and bob does not see carol's change (WorkingHoursTest::test_people_have_their_own_working_hours, JmapCalendarExtrasTest::test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state).",
            'JMAP AvailabilitySettings/get' => "Returns the caller's own Team availability settings singleton (CalendarAvailabilitySettingsTest).",
            'JMAP AvailabilitySettings/changes' => "Reports only the caller's own settings state (JmapCalendarExtrasTest::test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state).",
            'JMAP AvailabilitySettings/set' => "Writes only the caller's own settings rows; a calendarId outside the caller's own personal or Team event calendars is invalidProperties (CalendarAvailabilitySettingsTest::test_a_calendar_that_is_not_the_callers_source_is_refused).",
            'JMAP CalendarReplyMailbox/get' => "Returns the caller's own reply mailbox row, never the password (CalendarReplyMailboxApiTest).",
            'JMAP CalendarReplyMailbox/changes' => "Reports only the caller's own settings state (JmapCalendarExtrasTest::test_working_hours_singleton_round_trips_and_moves_the_shared_settings_state).",
            'JMAP CalendarReplyMailbox/set' => "Writes or deletes only the caller's own reply mailbox row (CalendarReplyMailboxApiTest).",
            'JMAP CalendarReplyMailbox/test' => "Tests only the caller's own stored mailbox; without one it is notFound (CalendarReplyMailboxApiTest, JmapCalendarExtrasTest::test_reply_mailbox_without_a_mailbox_is_null_and_test_is_not_found).",
            'GET /mail/account' => "Returns the caller's own mail account row, keyed by owner type user and their username (MailAccountApiTest).",
            'PUT /mail/account' => "Writes only the caller's own mail account row (MailAccountApiTest).",
            'POST /mail/account/test' => "Tests only the caller's own stored mail account (MailAccountApiTest).",
            'PUT /mail/account/drive-folder' => "Writes only the caller's own mail account row, and only a folder the caller sees inside their own Drive (MailAccountDriveFolderTest::test_only_a_folder_of_the_mailboxs_own_drive_can_be_chosen).",
            'GET /mail/image-senders' => "Lists only the caller's own rows (username from the token) (MailImageSendersTest::test_each_user_has_their_own_list).",
            'POST /mail/image-senders' => "Adds only to the caller's own list (username from the token) (MailImageSendersTest::test_each_user_has_their_own_list).",
            'DELETE /mail/image-senders/{senderId}' => "Removes only the caller's own rows (username from the token); another user's id removes nothing and answers the same 204 (MailImageSendersTest::test_each_user_has_their_own_list).",
            'GET /mail/images' => 'Remote images in mail are public web content behind a per-user HMAC: only URLs the server signed for the caller in Email/get are fetched, and the shared cache holds public images only (MailImageProxyTest).',
            'POST /mail/account/discover' => "Connects only the caller's own mail account; the rate limit is keyed by the caller (MailAccountDiscoveryTest).",
            'DELETE /mail/account' => "Deletes only the caller's own mail account and its index (MailAccountApiTest).",
            'JMAP Mailbox/get' => "Lists only the caller's own stored mailbox; another accountId is accountNotFound (CalendarReplyMailboxApiTest); a mail accountId is served only to its owner or Team members (MailJmapReadContractTest).",
            'JMAP Mailbox/changes' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Email/query' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Email/queryChanges' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Email/get' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Email/changes' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Thread/get' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Thread/changes' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Mailbox/set' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Email/set' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP Identity/get' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP EmailSubmission/set' => "Serves only mail accounts the caller may use (their own, or a Team's they belong to); any other accountId is accountNotFound (MailJmapReadContractTest::test_another_users_mail_account_is_account_not_found).",
            'JMAP MailAttachment/copyToDrive' => "Reads only mail accounts the caller may use (another accountId is accountNotFound) and writes only into a Drive folder the caller sees inside the mailbox owner's tree: their own for the personal mailbox, the Team's for a Team mailbox (MailAttachmentToDriveTest::test_someone_else_s_mailbox_folder_or_part_is_refused, test_a_team_mailbox_saves_only_into_that_teams_drive).",
            'JMAP AppPassword/queryChanges' => 'Always cannotCalculateChanges with no ids, whatever the state (#3229; AppPasswordTest::test_query_pages_with_position_limit_and_total).',
            'JMAP Device/queryChanges' => 'Always cannotCalculateChanges with no ids, whatever the state (#3229; AppPasswordTest::test_query_pages_with_position_limit_and_total).',
            'JMAP McpGrant/queryChanges' => 'Always cannotCalculateChanges with no ids, whatever the state (#3229; AppPasswordTest::test_query_pages_with_position_limit_and_total).',
            'JMAP FileShare/changes' => "Reports changes to the caller's own FileShare state only; another accountId is accountNotFound, and an outsider's state never moves (JmapFileShareTest, PushSourceConformanceTest).",
            'JMAP FileShare/queryChanges' => 'Always cannotCalculateChanges; it returns no ids (JmapFileShareTest).',
            'POST /contacts/imports/apple-archive' => "Unpacks only the caller's own uploaded blob (find() is scoped to the account) into a job folder keyed by a hash of their username (AppleArchiveImportApiTest::test_a_blob_of_another_user_is_unknown).",
            'POST /contacts/imports/apple-archive/{archiveId}/steps' => "Reads only the caller's own job folder (another user's archiveId is the 404 of an unknown one) and writes through the vCard import, which checks write access to addressBookId on every step (AppleArchiveImportApiTest::test_another_users_archive_is_not_found, test_a_read_only_address_book_is_refused).",
            'DELETE /contacts/imports/apple-archive/{archiveId}' => "Deletes only the caller's own job folder; another user's archiveId is the 404 of an unknown one (AppleArchiveImportApiTest::test_another_users_archive_is_not_found).",
            'POST /link-previews' => 'Issues a preview to the caller only, under a cache key with their username; a message embeds only ids issued to its sender (LinkPreviewServiceTest, ChatMessagePreviewsTest).',
        ];
        foreach ($selfOnly as $operation => $why) {
            $exempt[$operation] = ['reason' => ExemptionReason::SelfOnly, 'why' => $why];
        }

        $publicToken = [
            'GET /calendars/availability/feeds/{token}' => 'Public availability link token; AvailabilityPublicLinkTest::test_every_refusal_looks_the_same covers unknown, revoked, replaced and disabled-owner tokens.',
            'GET /calendars/feeds/{token}' => 'Calendar feed capability token; PublicAccessOwnershipTest covers scope calendar-feed.',
            'GET /calendar/rsvp/{token}' => 'RSVP capability token; PublicAccessOwnershipTest covers scope rsvp.',
            'POST /calendar/rsvp/{token}' => 'RSVP capability token; PublicAccessOwnershipTest covers scope rsvp.',
            'POST /files/share-sessions' => 'Public link token exchange; PublicAccessOwnershipTest covers the link-* scopes.',
            'GET /jmap/download-ticket/{secret}/{name}' => 'Download ticket secret; DriveOwnershipTest covers who may mint a ticket for which blob or path.',
            'GET /jmap/folder-download-ticket/{secret}/{name}' => 'Folder download ticket secret; DriveOwnershipTest covers who may mint one for which folder.',
        ];
        foreach ($publicToken as $operation => $why) {
            $exempt[$operation] = ['reason' => ExemptionReason::PublicToken, 'why' => $why];
        }

        $exempt['POST /jmap'] = [
            'reason' => ExemptionReason::JmapEnvelope,
            'why' => 'Each JMAP method is declared as its own operation.',
        ];

        ksort($exempt);

        return $exempt;
    }

    /**
     * @return array<string, string> operation => plan chunk id
     */
    public static function pending(): array
    {
        $pending = [];
        foreach ([
            'chunk-b-calendars' => self::pendingCalendars(),
            'chunk-c-tasks' => self::pendingTasks(),
            'chunk-d-notes' => self::pendingNotes(),
            'chunk-e-chat' => self::pendingChat(),
            'chunk-f-contacts' => self::pendingContacts(),
            'chunk-g-drive' => self::pendingDrive(),
            'chunk-h-account' => self::pendingAccount(),
            'chunk-p-public' => self::pendingPublic(),
        ] as $chunk => $operations) {
            foreach ($operations as $operation) {
                $pending[$operation] = $chunk;
            }
        }
        ksort($pending);

        return $pending;
    }

    /**
     * @return list<string>
     */
    public static function chunkIds(): array
    {
        return [
            'chunk-b-calendars',
            'chunk-c-tasks',
            'chunk-d-notes',
            'chunk-e-chat',
            'chunk-f-contacts',
            'chunk-g-drive',
            'chunk-h-account',
            'chunk-p-public',
        ];
    }

    /**
     * @return list<string>
     */
    private static function adminTargetOperations(): array
    {
        // REST routes under /admin/, and JMAP methods of the admin-only types on
        // urn:wgw:jmap:admin (AdminUser, AdminTeam, Federation*, ...).
        $operations = array_values(array_filter(
            self::allOperations(),
            static fn (string $operation): bool => str_contains($operation, ' /admin/')
                || str_starts_with($operation, self::jmapKey('Admin')),
        ));
        foreach (JmapMethodDispatcher::METHODS as $class) {
            if ($class::capability() === JmapCapabilities::ADMIN) {
                $operations[] = self::jmapKey($class::name());
            }
        }

        return array_values(array_unique($operations));
    }

    /**
     * @return list<string>
     */
    private static function pendingCalendars(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingTasks(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingNotes(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingChat(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingContacts(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingDrive(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingAccount(): array
    {
        return [
        ];
    }

    /**
     * @return list<string>
     */
    private static function pendingPublic(): array
    {
        return [
        ];
    }
}
