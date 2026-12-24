<?php

declare(strict_types=1);

namespace App\Dav;

use App\Dav\Auth\RequestAppPasswordScope;
use App\Dav\Auth\SabrePdoBasicAndCookieAuth;
use App\Dav\Server\AppAddressBookRoot;
use App\Dav\Server\AppCalDAVPrincipalCollection;
use App\Dav\Server\AppCalendarRoot;
use App\Dav\Server\AppFilesRootCollection;
use App\Dav\Server\AppPasswordScopePlugin;
use App\Dav\Server\AppUserFilesHomeCollection;
use App\Dav\Server\CalDavDeliveryRecipients;
use App\Dav\Server\CalendarImipDeliveryPlugin;
use App\Dav\Server\CalendarInviteAcceptPlugin;
use App\Dav\Server\CalendarMeetLinkPlugin;
use App\Dav\Server\CalendarPropfindReadPlugin;
use App\Dav\Server\CalendarScheduleDeliveryGuardPlugin;
use App\Dav\Server\CalendarScheduleNotifyPlugin;
use App\Dav\Server\CollectionReportReadPlugin;
use App\Dav\Server\DocYjsStateDavPlugin;
use App\Dav\Server\EventDispatchPlugin;
use App\Dav\Server\FileNodeIndexPlugin;
use App\Dav\Server\GroupFilesPrincipalCollection;
use App\Dav\Server\ProjectCollectionPropPatchPlugin;
use App\Dav\Server\PropIdEnsuringPlugin;
use App\Dav\Server\RecurrenceCapExceptionPlugin;
use App\Dav\Server\RecurrenceGuardPlugin;
use App\Dav\Server\SearchIndexPlugin;
use App\Dav\Server\TaskChangeObserverPlugin;
use App\Dav\Server\TaskOrganizerPinPlugin;
use App\Dav\Server\TeamGatedSharingPlugin;
use App\Dav\Server\VCardRepairPlugin;
use App\Dav\Server\WebdavWriteGuardPlugin;
use App\Dav\Server\WgwCalendarBackend;
use App\Dav\Server\WgwCardBackend;
use App\Dav\Server\WgwSchedulePlugin;
use App\Events\EventDispatch;
use App\Services\Calendars\CalendarMeetLinkWriteHook;
use App\Services\Contacts\MemberUriSanitizer;
use App\Services\Contacts\PropIdEnsurer;
use App\Services\Search\SearchIndexerService;
use App\Services\Teams\TeamColleagues;
use App\Support\WgwSettings;
use Illuminate\Support\Facades\DB;
use Psr\Log\NullLogger;
use Sabre\CalDAV;
use Sabre\CardDAV;
use Sabre\DAV;
use Sabre\DAV\Locks;
use Sabre\DAVACL;

final class SabreServerFactory
{
    public function __construct(
        private SearchIndexerService $searchIndexer,
        private CalendarMeetLinkWriteHook $meetLinkHook,
        private EventDispatch $eventDispatch,
    ) {}

    public function create(): DAV\Server
    {
        $cfg = WgwSettings::normalized();
        $tz = (string) ($cfg[WgwSettings::TIMEZONE] ?? 'UTC');
        date_default_timezone_set($tz);

        $pdo = DB::connection('wgw')->getPdo();

        $cal = (bool) ($cfg[WgwSettings::CALENDAR_ENABLED] ?? true);
        $card = (bool) ($cfg[WgwSettings::CONTACTS_ENABLED] ?? true);
        $files = (bool) ($cfg[WgwSettings::FILES_ENABLED] ?? true);

        $authBackend = new SabrePdoBasicAndCookieAuth($pdo, [
            'digestColumn' => 'digest',
        ]);
        $authBackend->setRealm((string) ($cfg[WgwSettings::AUTH_REALM] ?? 'SabreDAV'));
        $scopeHolder = new RequestAppPasswordScope;
        $authBackend->setScopeHolder($scopeHolder);

        $authPlugin = new DAV\Auth\Plugin($authBackend);

        $principalBackend = new DAVACL\PrincipalBackend\PDO($pdo);

        $nodes = [];
        if ($cal || $card) {
            $nodes[] = new AppCalDAVPrincipalCollection(
                $principalBackend,
                $authPlugin,
                app(TeamColleagues::class),
                app(CalDavDeliveryRecipients::class),
            );
        }
        if ($cal) {
            // Collections whose kind is davHidden() are API-only: hidden from
            // home-set enumeration and from direct DAV access.
            $caldavBackend = new WgwCalendarBackend($pdo);
            $nodes[] = new AppCalendarRoot($principalBackend, $caldavBackend, $authPlugin, scope: $scopeHolder);
        }
        if ($card) {
            $carddavBackend = new WgwCardBackend($pdo);
            $nodes[] = new AppAddressBookRoot($principalBackend, $carddavBackend, $authPlugin, scope: $scopeHolder);
        }
        if ($files) {
            $nodes[] = new AppFilesRootCollection([
                new AppUserFilesHomeCollection($principalBackend, 'users', $authPlugin),
                new GroupFilesPrincipalCollection($principalBackend, 'groups', $authPlugin),
            ]);
        }

        if ($nodes === []) {
            throw new \RuntimeException(
                'Invalid configuration: enable at least one of calendar, contacts, or files in app settings.'
            );
        }

        $server = new DAV\Server($nodes);
        $server->setBaseUri((string) ($cfg[WgwSettings::BASE_URI] ?? '/'));
        $server->setLogger(new NullLogger);

        $server->addPlugin($authPlugin);
        $server->addPlugin(new AppPasswordScopePlugin($authPlugin, $scopeHolder));
        $server->addPlugin(app(WebdavWriteGuardPlugin::class));
        $server->addPlugin(app(ProjectCollectionPropPatchPlugin::class));
        $server->addPlugin(app(DocYjsStateDavPlugin::class));
        $server->addPlugin(new SearchIndexPlugin($this->searchIndexer));
        $server->addPlugin(app(FileNodeIndexPlugin::class));
        $server->addPlugin(new EventDispatchPlugin($this->eventDispatch));
        $server->addPlugin(app(TaskChangeObserverPlugin::class));
        $server->addPlugin(new Locks\Plugin(new Locks\Backend\PDO($pdo)));
        if ((bool) ($cfg[WgwSettings::BROWSER_PLUGIN] ?? false)) {
            $server->addPlugin(new DAV\Browser\Plugin);
        }
        $server->addPlugin(new DAV\Sync\Plugin);

        if ($cal || $card) {
            $server->addPlugin(app(TeamGatedSharingPlugin::class));
        }
        if ($cal || $card || $files) {
            // Stock DAVACL allows unauthenticated access and switches off the auth plugin's
            // automatic login requirement. The challenge then only comes from a privilege
            // check on a node that exists, so /principals/<user>/ and /files/users/<user>/
            // (hidden from anyone but the owner) answered 404 and native clients stopped
            // asking for the password. No DAV path here is public: always challenge.
            $acl = new DAVACL\Plugin;
            $acl->allowUnauthenticatedAccess = false;
            $server->addPlugin($acl);
            $server->addPlugin(new CollectionReportReadPlugin);
        }

        if ($cal) {
            $server->addPlugin(new CalendarPropfindReadPlugin);
            $server->addPlugin(new CalDAV\Plugin);
            $server->addPlugin(new RecurrenceCapExceptionPlugin);
            $server->addPlugin(new TaskOrganizerPinPlugin);
            $server->addPlugin(app(CalendarInviteAcceptPlugin::class));
            $server->addPlugin(app(WgwSchedulePlugin::class));
            $server->addPlugin(app(CalendarScheduleDeliveryGuardPlugin::class));
            $server->addPlugin(app(CalendarScheduleNotifyPlugin::class));
            $server->addPlugin(new CalDAV\SharingPlugin);
            $server->addPlugin(new CalDAV\ICSExportPlugin);
            $server->addPlugin(new CalendarMeetLinkPlugin($this->meetLinkHook));
            $server->addPlugin(new RecurrenceGuardPlugin);
            $server->addPlugin(app(CalendarImipDeliveryPlugin::class));
        }

        if ($card) {
            $server->addPlugin(new VCardRepairPlugin);
            $server->addPlugin(new CardDAV\Plugin);
            $server->addPlugin(new CardDAV\VCFExportPlugin);
            $server->addPlugin(new PropIdEnsuringPlugin(
                new PropIdEnsurer,
                new MemberUriSanitizer,
                PropIdEnsuringPlugin::cardBackendFromConnection(),
            ));
        }

        return $server;
    }
}
