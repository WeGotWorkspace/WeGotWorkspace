<?php

declare(strict_types=1);

namespace App\Providers;

use App\Auth\SabreUserProvider;
use App\Dav\Server\CalDavDeliveryRecipients;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Auth\Policy\SecurityPolicy;
use App\Services\Auth\SabreCredentialValidator;
use App\Services\Calendars\Imip\Dkim\DnsTxtResolver;
use App\Services\Calendars\Imip\Dkim\SystemDnsTxtResolver;
use App\Services\Collab\Log\CollabLogNodes;
use App\Services\Drive\DriveShareOwnerReach;
use App\Services\Federation\Host\HttpPartnerDiscovery;
use App\Services\Federation\Host\PartnerDiscovery;
use App\Services\Imap\ImapSocketTransport;
use App\Services\Imap\ImapTransport;
use App\Services\Installer\DnsInstallerIpv4Resolver;
use App\Services\Installer\InstallerIpv4Resolver;
use App\Services\Installer\WgwConfigMigrator;
use App\Services\Jmap\Admin\AdminPushSources;
use App\Services\Jmap\Blobs\DiskFreeSpaceSource;
use App\Services\Jmap\Blobs\FreeSpaceSource;
use App\Services\Jmap\Blobs\JmapBlobGarbageCollector;
use App\Services\Jmap\Blobs\JmapBlobReferenceGuard;
use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\FileNodes\FileNodeContentHasher;
use App\Services\Jmap\FileNodes\FileNodeRootMarkers;
use App\Services\Jmap\Guest\GuestJmapAccounts;
use App\Services\Jmap\Guest\GuestJmapGateway;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Services\Jmap\JmapRequestContext;
use App\Services\Jmap\Push\PushSourceRegistry;
use App\Services\Jmap\Push\PushStateSource;
use App\Services\Jmap\Push\Sources\AdminTeamsPushSource;
use App\Services\Jmap\Push\Sources\AdminUsersPushSource;
use App\Services\Jmap\Push\Sources\AppPasswordsPushSource;
use App\Services\Jmap\Push\Sources\CalendarInboxPushSource;
use App\Services\Jmap\Push\Sources\CalendarSettingsPushSource;
use App\Services\Jmap\Push\Sources\CalendarsPushSource;
use App\Services\Jmap\Push\Sources\CalendarSubscriptionsPushSource;
use App\Services\Jmap\Push\Sources\ChatPushSource;
use App\Services\Jmap\Push\Sources\ContactsPushSource;
use App\Services\Jmap\Push\Sources\DevicesPushSource;
use App\Services\Jmap\Push\Sources\DocThreadsPushSource;
use App\Services\Jmap\Push\Sources\FederationClientPushSource;
use App\Services\Jmap\Push\Sources\FederationIdentityPushSource;
use App\Services\Jmap\Push\Sources\FederationInvitationPushSource;
use App\Services\Jmap\Push\Sources\FederationPartnerPushSource;
use App\Services\Jmap\Push\Sources\FederationProviderPushSource;
use App\Services\Jmap\Push\Sources\FileSharesPushSource;
use App\Services\Jmap\Push\Sources\FilesPushSource;
use App\Services\Jmap\Push\Sources\InboxPushSource;
use App\Services\Jmap\Push\Sources\MailPushSource;
use App\Services\Jmap\Push\Sources\McpGrantsPushSource;
use App\Services\Jmap\Push\Sources\MeetCallsPushSource;
use App\Services\Jmap\Push\Sources\NotesPushSource;
use App\Services\Jmap\Push\Sources\ProjectsPushSource;
use App\Services\Jmap\Push\Sources\RtcRoomsPushSource;
use App\Services\Jmap\Push\Sources\SettingsPushSource;
use App\Services\Jmap\Push\Sources\TasksPushSource;
use App\Services\Jmap\Push\Sources\TeamAvailabilityPushSource;
use App\Services\Jmap\Push\Sources\TeamsPushSource;
use App\Services\Jmap\Push\Sources\ThreadEntriesPushSource;
use App\Services\Jmap\Push\Sources\VersionsPushSource;
use App\Services\Mail\Discovery\MailDnsResolver;
use App\Services\Mail\Discovery\MailLoginProbe;
use App\Services\Mail\Discovery\SocketMailLoginProbe;
use App\Services\Mail\Discovery\SystemMailDnsResolver;
use App\Services\Mail\Jmap\MailJmapAccounts;
use App\Services\Mail\MailSmtpGateway;
use App\Services\Mail\SymfonyMailSmtpGateway;
use App\Services\Mail\Sync\MailImapPool;
use App\Services\Mail\Write\MailCreationIds;
use App\Services\Projects\ProjectCollaboratorGrants;
use App\Services\Projects\ProjectFolderRegistry;
use App\Services\Projects\ProjectMarkers;
use App\Services\Projects\ProjectRegistry;
use App\Services\Tasks\Threads\TaskThreadSubject;
use App\Services\Teams\TeamColleagues;
use App\Services\Teams\TeamMembershipReader;
use App\Services\Teams\TeamRoles;
use App\Services\Threads\ThreadSubjectRegistry;
use App\Services\Versions\VersionLocks;
use App\Services\Versions\VersionMaintenance;
use App\Services\Versions\VersionMarkers;
use App\Services\Versions\VersionRecorder;
use App\Storage\StoragePaths;
use App\Storage\WgwStorage;
use App\Support\Timing\RequestTimings;
use App\Support\WgwDatabaseProbe;
use App\Support\WgwInstallConfig;
use App\Support\WgwRuntimeEnvBridge;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\ServiceProvider;

final class WgwServiceProvider extends ServiceProvider
{
    /** @var list<class-string<PushStateSource>> */
    private const PUSH_SOURCES = [
        NotesPushSource::class,
        CalendarsPushSource::class,
        ContactsPushSource::class,
        ChatPushSource::class,
        FilesPushSource::class,
        TasksPushSource::class,
        InboxPushSource::class,
        DocThreadsPushSource::class,
        ThreadEntriesPushSource::class,
        RtcRoomsPushSource::class,
        ProjectsPushSource::class,
        MeetCallsPushSource::class,
        TeamAvailabilityPushSource::class,
        MailPushSource::class,
        AppPasswordsPushSource::class,
        DevicesPushSource::class,
        McpGrantsPushSource::class,
        VersionsPushSource::class,
        FileSharesPushSource::class,
        SettingsPushSource::class,
        CalendarInboxPushSource::class,
        CalendarSubscriptionsPushSource::class,
        CalendarSettingsPushSource::class,
        TeamsPushSource::class,
        AdminUsersPushSource::class,
        AdminTeamsPushSource::class,
        FederationProviderPushSource::class,
        FederationPartnerPushSource::class,
        FederationIdentityPushSource::class,
        FederationInvitationPushSource::class,
        FederationClientPushSource::class,
        ...AdminPushSources::SOURCES,
    ];

    public function register(): void
    {
        $this->app->singleton(WgwInstallConfig::class);
        $this->app->singleton(InstallerIpv4Resolver::class, DnsInstallerIpv4Resolver::class);
        $this->app->singleton(WgwDatabaseProbe::class);
        $this->app->singleton(StoragePaths::class);
        $this->app->singleton(WgwStorage::class);
        $this->app->bind(ImapTransport::class, ImapSocketTransport::class);
        $this->app->bind(MailSmtpGateway::class, SymfonyMailSmtpGateway::class);
        $this->app->bind(MailLoginProbe::class, SocketMailLoginProbe::class);
        $this->app->bind(MailDnsResolver::class, SystemMailDnsResolver::class);
        $this->app->bind(PartnerDiscovery::class, HttpPartnerDiscovery::class);
        $this->app->bind(DnsTxtResolver::class, SystemDnsTxtResolver::class);
        $this->app->scoped(JmapRequestContext::class);
        $this->app->scoped(MailImapPool::class);
        $this->app->scoped(MailJmapAccounts::class);
        $this->app->scoped(MailCreationIds::class);
        $this->app->scoped(FileNodeContentHasher::class);
        // One read of the security policy per request (#3049); the writer forgets it after a save.
        $this->app->scoped(SecurityPolicy::class);
        $this->app->singleton(FreeSpaceSource::class, DiskFreeSpaceSource::class);

        // One marker batch per request: every index write in it shares the pending root set.
        $this->app->scoped(FileNodeRootMarkers::class);

        // Version history (Epic #2399): the held lock set and replacements waiting for adoption
        // belong to one request or job. The deferred step runs after the response, once per document.
        $this->app->scoped(VersionLocks::class, static function ($app): VersionLocks {
            $locks = new VersionLocks;
            $locks->onScopeExit(static function (string $documentId) use ($app): void {
                defer(static fn () => $app->make(VersionMaintenance::class)->run($documentId), 'file-versions:'.$documentId, always: true);
            });

            return $locks;
        });
        $this->app->scoped(VersionRecorder::class);
        $this->app->scoped(VersionMarkers::class);
        $this->app->scoped(CollabLogNodes::class);

        // Group memberships and account status of share owners, cached for one request. Laravel only flushes scoped
        // instances in Octane and queue workers, and route-cached controllers keep the instance
        // they were built with, so the cache is also cleared in place whenever a request starts.
        $this->app->scoped(DriveShareOwnerReach::class);
        // The admin role (#1925) is cached the same way: a role change must count on the next request.
        $this->app->scoped(AdminRoleResolver::class);
        $this->app->rebinding('request', static function ($app): void {
            if ($app->resolved(DriveShareOwnerReach::class)) {
                $app->make(DriveShareOwnerReach::class)->forgetOwnerState();
            }
            if ($app->resolved(AdminRoleResolver::class)) {
                $app->make(AdminRoleResolver::class)->forget();
            }
            if ($app->resolved(VersionRecorder::class)) {
                $app->make(VersionRecorder::class)->forgetHeldReplacements();
            }
            if ($app->resolved(CollabLogNodes::class)) {
                $app->make(CollabLogNodes::class)->forgetHeld();
            }
        });

        // Colleague sets (Epic #1915) and Team memberships, memoised for one request and cleared in place the same way.
        $this->app->scoped(TeamMembershipReader::class);
        $this->app->scoped(WgwSettings::class);
        $this->app->scoped(TeamColleagues::class, static fn ($app): TeamColleagues => new TeamColleagues(
            $app->make(TeamMembershipReader::class),
            static fn (): AdminRoleResolver => $app->make(AdminRoleResolver::class),
        ));
        // Project folder keys (#817): read once per request by the Drive guards.
        $this->app->scoped(ProjectFolderRegistry::class);
        // Which Project owns a collection (#817 B1): read once per request by the collection guards.
        $this->app->scoped(ProjectRegistry::class);
        // What a collaborator grant opens (#2841): read once per request by the access checks.
        $this->app->scoped(ProjectCollaboratorGrants::class);
        $this->app->scoped(TeamRoles::class, static fn ($app): TeamRoles => new TeamRoles(
            $app->make(TeamColleagues::class),
            static fn (): AdminRoleResolver => $app->make(AdminRoleResolver::class),
            $app->make(ProjectMarkers::class),
        ));
        $this->app->rebinding('request', static function ($app): void {
            if ($app->resolved(TeamColleagues::class)) {
                $app->make(TeamColleagues::class)->forgetRequestState();
            }
            if ($app->resolved(TeamMembershipReader::class)) {
                $app->make(TeamMembershipReader::class)->forget();
            }
            if ($app->resolved(MailJmapAccounts::class)) {
                $app->make(MailJmapAccounts::class)->forget();
            }
            if ($app->resolved(MailCreationIds::class)) {
                $app->make(MailCreationIds::class)->forget();
            }
            if ($app->resolved(TeamRoles::class)) {
                $app->make(TeamRoles::class)->forget();
            }
            if ($app->resolved(ProjectFolderRegistry::class)) {
                $app->make(ProjectFolderRegistry::class)->forget();
            }
            if ($app->resolved(ProjectRegistry::class)) {
                $app->make(ProjectRegistry::class)->forget();
            }
            if ($app->resolved(ProjectCollaboratorGrants::class)) {
                $app->make(ProjectCollaboratorGrants::class)->forget();
            }
            $app->forgetInstance(WgwSettings::class);
        });

        // Principals one CalDAV local delivery may open (#1922): never carried into the next request.
        $this->app->scoped(CalDavDeliveryRecipients::class);
        $this->app->rebinding('request', static function ($app): void {
            if ($app->resolved(CalDavDeliveryRecipients::class)) {
                $app->make(CalDavDeliveryRecipients::class)->forget();
            }
        });

        // JMAP envelope: the method-handler and capability-provider lists are
        // class constants (autowiring cannot construct lists); resolving them
        // here keeps the services free of container references.
        $this->app->singleton(
            JmapMethodDispatcher::class,
            fn ($app): JmapMethodDispatcher => new JmapMethodDispatcher(
                JmapMethodDispatcher::METHODS,
                $app->make(...),
                $app->make(JmapRequestContext::class),
                $app->make(RequestTimings::class),
            ),
        );
        $this->app->singleton(
            JmapCapabilitySet::class,
            fn ($app): JmapCapabilitySet => new JmapCapabilitySet(
                $app->make(JmapMethodDispatcher::class),
                array_map($app->make(...), JmapCapabilitySet::PROVIDERS),
            ),
        );
        // Guest uploads (#1715): their own method list and capability set,
        // and a registry the gate fills for the authenticated guest only.
        $this->app->scoped(GuestJmapAccounts::class);
        $this->app->rebinding('request', static function ($app): void {
            if ($app->resolved(GuestJmapAccounts::class)) {
                $app->make(GuestJmapAccounts::class)->forget();
            }
        });
        $this->app->singleton(
            GuestJmapGateway::class,
            function ($app): GuestJmapGateway {
                $dispatcher = new JmapMethodDispatcher(
                    GuestJmapGateway::METHODS,
                    $app->make(...),
                    $app->make(JmapRequestContext::class),
                    $app->make(RequestTimings::class),
                );

                return new GuestJmapGateway(
                    $dispatcher,
                    new JmapCapabilitySet($dispatcher, array_map($app->make(...), GuestJmapGateway::PROVIDERS)),
                );
            },
        );
        $this->app->singleton(
            JmapBlobReferenceGuard::class,
            fn ($app): JmapBlobReferenceGuard => new JmapBlobReferenceGuard(
                array_map($app->make(...), JmapBlobGarbageCollector::CHECKERS),
            ),
        );
        // Push sources (Epic #2525): the one list of what can wake a browser. The order is the order of the
        // types in the event id. The resolver, the OpenAPI type list and the types table in the docs follow it.
        $this->app->singleton(
            PushSourceRegistry::class,
            fn ($app): PushSourceRegistry => new PushSourceRegistry(array_map($app->make(...), self::PUSH_SOURCES)),
        );
        // Thread subject types (#2173). Another app with threads registers here.
        $this->app->singleton(ThreadSubjectRegistry::class, function ($app): ThreadSubjectRegistry {
            $registry = new ThreadSubjectRegistry;
            $registry->register($app->make(TaskThreadSubject::class));

            return $registry;
        });
    }

    public function boot(): void
    {
        Auth::provider('sabre', function ($app): SabreUserProvider {
            return new SabreUserProvider($app->make(SabreCredentialValidator::class));
        });

        $this->app->make(WgwConfigMigrator::class)->migrateIfNeeded(clearConfig: false);
        WgwRuntimeEnvBridge::apply($this->app->make(WgwInstallConfig::class));

        $install = $this->app->make(WgwInstallConfig::class);
        $data = rtrim($install->dataDir(), '/');
        $files = rtrim($install->filesDir(), '/');

        $wgw = (array) config('database.connections.wgw', []);
        if (($wgw['driver'] ?? '') === 'sqlite') {
            $database = (string) ($wgw['database'] ?? '');
            if ($database !== '' && $database !== ':memory:' && ! $this->isAbsolutePath($database)) {
                $wgw['database'] = $install->resolveInstallPath($database);
            }
        }

        config([
            'wgw.data_dir' => $data,
            'filesystems.disks.wgw_data.root' => $data,
            'filesystems.disks.wgw_files.root' => $files,
            'filesystems.disks.wgw_notes.root' => $files,
            'database.connections.wgw' => $wgw,
        ]);
    }

    private function isAbsolutePath(string $path): bool
    {
        if ($path !== '' && $path[0] === '/') {
            return true;
        }

        return \PHP_OS_FAMILY === 'Windows'
            && strlen($path) > 2
            && ctype_alpha($path[0])
            && $path[1] === ':';
    }
}
