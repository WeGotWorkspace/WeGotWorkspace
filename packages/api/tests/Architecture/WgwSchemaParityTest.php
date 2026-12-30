<?php

declare(strict_types=1);

namespace Tests\Architecture;

use Illuminate\Support\Facades\Schema;
use Tests\Support\WgwDatabaseTestCase;
use Tests\Support\WgwTestDatabase;

final class WgwSchemaParityTest extends WgwDatabaseTestCase
{
    public function test_wgw_migrations_create_expected_tables(): void
    {
        foreach ([
            'users',
            'principals',
            'groupmembers',
            'app_settings',
            'calendar_reply_mailboxes',
            'calendarobjects',
            'cards',
            'app_update_history',
            'api_refresh_tokens',
            'native_devices',
            'native_auth_codes',
            'api_password_reset_tokens',
            'api_revoked_tokens',
            'meet_peers',
            'meet_messages',
            'meet_reservations',
            'collab_peers',
            'collab_messages',
            'principal_peers',
            'principal_messages',
            'drive_starred_items',
            'search_documents',
            'search_terms',
            'jmap_contact_states',
            'calendar_rsvp_tokens',
            'mail_accounts',
            'mail_mailboxes',
            'mail_threads',
            'mail_messages',
            'mail_changes',
            'mail_snoozes',
            'mail_scheduled_sends',
            'mail_image_senders',
            'mail_signatures',
            'calendar_subscriptions',
            'calendar_feed_tokens',
            'calendar_share_dismissals',
            'calendar_availability_owners',
            'calendar_availability_prefs',
            'addressbook_shares',
            'addressbook_share_dismissals',
            'note_stars',
            'note_yjs_state',
            'task_yjs_state',
            'doc_yjs_state',
            'collab_epochs',
            'collab_update_log',
            'collab_epoch_archives',
            'oauth_clients',
            'oauth_auth_codes',
            'oauth_access_tokens',
            'oauth_refresh_tokens',
            'mcp_audit_events',
            'mcp_sessions',
            'mcp_consents',
            'docs_thread_index',
            'thread_index',
            'app_passwords',
            'user_mfa',
            'mfa_recovery_codes',
            'auth_challenges',
            'notifications',
            'notification_deliveries',
            'notification_markers',
            'jmap_file_node_root_markers',
            'jmap_file_node_departures',
            'push_subscriptions',
            'rtc_relay_events',
            'team_admins',
            'projects',
            'project_resources',
            'project_markers',
        ] as $table) {
            $this->assertTrue(
                Schema::connection('wgw')->hasTable($table),
                "Expected wgw table {$table} after migrate:fresh (driver: ".WgwTestDatabase::driver().').',
            );
        }

        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_peers', 'owner_user'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_reservations', 'created_by'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_reservations', 'expires_at'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_reservations', 'activated_at'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_rsvp_tokens', 'token_hash'));
        $this->assertFalse(Schema::connection('wgw')->hasColumn('calendar_rsvp_tokens', 'token'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_feed_tokens', 'token_hash'));
        $this->assertFalse(Schema::connection('wgw')->hasColumn('calendar_feed_tokens', 'token'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_feed_tokens', 'mode'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_feed_tokens', 'calendarid'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_availability_owners', 'updated_at'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('calendar_availability_prefs', 'updated_at'));
        $this->assertFalse(Schema::connection('wgw')->hasColumn('calendar_feed_tokens', 'owner_username'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('oauth_clients', 'cimd_url'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('mcp_audit_events', 'outcome'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('users', 'enabled'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('users', 'ui_session_epoch'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('users', 'access_token_epoch'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('users', 'dav_password_used_at'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('app_passwords', 'token_hash'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('user_mfa', 'last_used_step'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('auth_challenges', 'pending_secret'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'family_id'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'rotated_at'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'successor_hash'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'successor_token'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'access_token_epoch'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('api_refresh_tokens', 'parent_family_id'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('collab_peers', 'access'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('collab_peers', 'browser_id'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('principal_peers', 'browser_id'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_peers', 'caps'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('meet_peers', 'net'));
        $this->assertFalse(Schema::connection('wgw')->hasTable('rtc_session_metrics'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('cards', 'uid'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('push_subscriptions', 'scopes'));
        $this->assertTrue(Schema::connection('wgw')->hasColumn('notification_deliveries', 'endpoint_hash'));
    }

    /** #1609: one UID per address book, and one URI per address book on MySQL too. */
    public function test_cards_have_unique_uid_and_uri_per_address_book(): void
    {
        $unique = collect(Schema::connection('wgw')->getIndexes('cards'))
            ->filter(static fn (array $index): bool => (bool) $index['unique'])
            ->map(static fn (array $index): array => $index['columns'])
            ->values()
            ->all();

        $this->assertContains(['addressbookid', 'uid'], $unique);
        $this->assertContains(['addressbookid', 'uri'], $unique);
    }
}
