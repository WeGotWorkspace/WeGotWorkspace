<?php

declare(strict_types=1);

namespace App\Services\Settings;

final class SettingKeys
{
    public const TIMEZONE = 'timezone';

    public const BASE_URI = 'base_uri';

    public const AUTH_REALM = 'auth_realm';

    public const BROWSER_PLUGIN = 'browser_plugin';

    public const FILES_ENABLED = 'files_enabled';

    public const CALENDAR_ENABLED = 'calendar_enabled';

    /** When false, Calendar does not email new external invitations. Updates to people already invited, cancellations, and RSVP replies still send. Default true. */
    public const IMIP_EXTERNAL_ENABLED = 'imip_external_enabled';

    /** Maximum outbound invitation emails per user per hour, clamped to {@see IMIP_DAILY_LIMIT}. Default 100. */
    public const IMIP_HOURLY_LIMIT = 'imip_hourly_limit';

    /** Maximum outbound invitation emails per user per day. Default 300. */
    public const IMIP_DAILY_LIMIT = 'imip_daily_limit';

    public const CONTACTS_ENABLED = 'contacts_enabled';

    public const TASKS_ENABLED = 'tasks_enabled';

    public const MAIL_ENABLED = 'mail_enabled';

    public const MCP_ENABLED = 'mcp_enabled';

    public const RTC_STUN_URL = 'rtc_stun_url';

    public const RTC_TURN_URL = 'rtc_turn_url';

    /**
     * Shared secret for TURN REST credentials (coturn `use-auth-secret`).
     * Write-only: never returned by the admin API and never logged.
     */
    public const RTC_TURN_SECRET = 'rtc_turn_secret';

    public const MEET_MAX_PEERS = 'meet_max_peers';

    /** Highest video profile any client on this instance may send. */
    public const MEET_MAX_VIDEO_PROFILE = 'meet_max_video_profile';

    /** Highest video profile a sender may use while its pair is relayed. */
    public const MEET_MAX_VIDEO_PROFILE_RELAY = 'meet_max_video_profile_relay';

    /** Admin switch: browsers write detailed RTC logs to their console. */
    public const RTC_DEBUG_LOGGING = 'rtc_debug_logging';

    /** Admin switch: every peer connection uses the TURN relay only. */
    public const RTC_FORCE_RELAY = 'rtc_force_relay';

    /**
     * Admin switch "Pass video on in large calls" (#2562 relay tree): a camera that many
     * people show is passed on by up to two desktops in the call. Default off.
     */
    public const MEET_RELAY_TREE = 'meet_relay_tree';

    /**
     * When false, Meet chat stops fetching previews of outside links (#2492).
     * Previews already on messages, and their images, keep showing. Default true.
     */
    public const LINK_PREVIEWS_EXTERNAL_ENABLED = 'link_previews_external_enabled';

    public const MAIL_SMTP_HOST = 'mail_smtp_host';

    public const MAIL_SMTP_PORT = 'mail_smtp_port';

    public const MAIL_SMTP_SECURITY = 'mail_smtp_security';

    public const MAIL_DELIVERY_FROM = 'mail_delivery_from';

    public const MAIL_DELIVERY_TRANSPORT = 'mail_delivery_transport';

    public const MAIL_DELIVERY_SMTP_HOST = 'mail_delivery_smtp_host';

    public const MAIL_DELIVERY_SMTP_PORT = 'mail_delivery_smtp_port';

    public const MAIL_DELIVERY_SMTP_SECURITY = 'mail_delivery_smtp_security';

    public const MAIL_DELIVERY_SMTP_USERNAME = 'mail_delivery_smtp_username';

    public const MAIL_DELIVERY_SMTP_PASSWORD = 'mail_delivery_smtp_password';

    public const MAIL_DELIVERY_LAST_TEST_SEND = 'mail_delivery_last_test_send';

    /**
     * Admin choice of release feed on ZIP installs. Written only by
     * UpdateChannelSettingService, so it is not in {@see all()}.
     */
    public const UPDATE_CHANNEL = 'update_channel';

    /**
     * Home workspace as identity provider (Epic #2569). Written only by
     * FederationProviderSettings, so none of the three is in {@see all()}.
     * The switch is off by default; the secret is generated once and never returned.
     */
    public const FEDERATION_PROVIDER_ENABLED = 'federation_provider_enabled';

    /** JSON list of host origins that may use a client metadata document. Empty allows no fetch. */
    public const FEDERATION_ALLOWED_ORIGINS = 'federation_allowed_origins';

    /** Key of the pairwise `sub` HMAC. Not derived from APP_KEY, so a key rotation keeps every subject. */
    public const FEDERATION_SECRET = 'federation_secret';

    /**
     * @return list<string>
     */
    public static function all(): array
    {
        return [
            self::TIMEZONE,
            self::BASE_URI,
            self::AUTH_REALM,
            self::BROWSER_PLUGIN,
            self::FILES_ENABLED,
            self::CALENDAR_ENABLED,
            self::IMIP_EXTERNAL_ENABLED,
            self::IMIP_HOURLY_LIMIT,
            self::IMIP_DAILY_LIMIT,
            self::CONTACTS_ENABLED,
            self::TASKS_ENABLED,
            self::MAIL_ENABLED,
            self::MCP_ENABLED,
            self::RTC_STUN_URL,
            self::RTC_TURN_URL,
            self::RTC_TURN_SECRET,
            self::MEET_MAX_PEERS,
            self::MEET_MAX_VIDEO_PROFILE,
            self::MEET_MAX_VIDEO_PROFILE_RELAY,
            self::RTC_DEBUG_LOGGING,
            self::RTC_FORCE_RELAY,
            self::MEET_RELAY_TREE,
            self::LINK_PREVIEWS_EXTERNAL_ENABLED,
            self::MAIL_SMTP_HOST,
            self::MAIL_SMTP_PORT,
            self::MAIL_SMTP_SECURITY,
            self::MAIL_DELIVERY_FROM,
            self::MAIL_DELIVERY_TRANSPORT,
            self::MAIL_DELIVERY_SMTP_HOST,
            self::MAIL_DELIVERY_SMTP_PORT,
            self::MAIL_DELIVERY_SMTP_SECURITY,
            self::MAIL_DELIVERY_SMTP_USERNAME,
        ];
    }
}
