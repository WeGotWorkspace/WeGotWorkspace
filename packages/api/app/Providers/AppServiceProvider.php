<?php

declare(strict_types=1);

namespace App\Providers;

use App\Database\WgwSqliteConnection;
use App\Database\WgwSqliteConnector;
use App\Dav\Server\SubscriptionCalendars;
use App\Dav\Storage\DavPayloadCodec;
use App\Dav\Storage\PlainDavPayloadCodec;
use App\Events\EventDispatch;
use App\Events\NotifyListener;
use App\Events\ProjectCollaboratorRemoved;
use App\Http\Middleware\VersionCheckpointBodyLimit;
use App\Http\RateLimiting\MailImageRateLimiters;
use App\Http\RateLimiting\RtcRoomRateLimiters;
use App\Http\RateLimiting\VersionRateLimiters;
use App\Models\OauthClient;
use App\Services\Mail\Images\MailImageCache;
use App\Services\Mcp\ConsentIntent;
use App\Services\Mcp\McpOAuthSubscriber;
use App\Services\Mcp\McpRedirectUris;
use App\Services\Mcp\McpScopes;
use App\Services\Mcp\PassportKeyStore;
use App\Services\Notify\ExternalNotifications;
use App\Services\Notify\MinishlinkWebPushSender;
use App\Services\Notify\NotificationSource;
use App\Services\Notify\NotificationViews;
use App\Services\Notify\NotifiedRecipients;
use App\Services\Notify\Sources\AlertDueNotificationSource;
use App\Services\Notify\Sources\CalendarSchedulingNotificationSource;
use App\Services\Notify\Sources\ChatNotificationSource;
use App\Services\Notify\Sources\CollectionSharedNotificationSource;
use App\Services\Notify\Sources\DocsNotificationSource;
use App\Services\Notify\Sources\MeetNotificationSource;
use App\Services\Notify\Sources\TaskMentionNotificationSource;
use App\Services\Notify\Sources\TaskNoticeNotificationSource;
use App\Services\Notify\WebPushSender;
use App\Services\Principal\PrincipalSignalingService;
use App\Services\Rtc\MeetVideoFramesGate;
use App\Support\AppPaths;
use App\Support\AppVersion;
use App\Support\CspFormActions;
use App\Support\CspNonce;
use App\Support\SqliteTextLobStatement;
use App\Support\WindowedRateLimiter;
use Illuminate\Cache\RateLimiter;
use Illuminate\Database\Connection;
use Illuminate\Database\Events\ConnectionEstablished;
use Illuminate\Foundation\Events\DiagnosingHealth;
use Illuminate\Http\Resources\Json\JsonResource;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\View;
use Illuminate\Support\ServiceProvider;
use Laravel\Passport\Events\AccessTokenCreated;
use Laravel\Passport\Events\RefreshTokenCreated;
use Laravel\Passport\Passport;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        // Immediate SQLite transactions on PHP 8.3 too (see WgwSqliteConnection).
        Connection::resolverFor('sqlite', static fn ($pdo, $database, $prefix, $config) => new WgwSqliteConnection($pdo, $database, $prefix, $config));
        // WAL journal mode that never fails a request (see WgwSqliteConnector).
        $this->app->bind('db.connector.sqlite', WgwSqliteConnector::class);
        $this->app->scoped(SubscriptionCalendars::class);
        // Each kind that stores references names its source here (#3034).
        $this->app->tag([AlertDueNotificationSource::class, CalendarSchedulingNotificationSource::class, ChatNotificationSource::class, CollectionSharedNotificationSource::class, DocsNotificationSource::class, MeetNotificationSource::class, TaskMentionNotificationSource::class, TaskNoticeNotificationSource::class], NotificationSource::TAG);
        // Who is from outside is asked once per request or job: the inbox and its views share it (#3034).
        $this->app->scoped(ExternalNotifications::class);
        // Resolved sources are kept for one request or job (#3034).
        $this->app->scoped(NotificationViews::class, static fn ($app): NotificationViews => new NotificationViews(
            $app->tagged(NotificationSource::TAG),
            $app->make(ExternalNotifications::class),
        ));
        $this->app->singleton(DavPayloadCodec::class, PlainDavPayloadCodec::class);
        $this->app->singleton(CspNonce::class);
        $this->app->singleton(MailImageCache::class, static fn (): MailImageCache => MailImageCache::fromConfig());
        $this->app->singleton(CspFormActions::class);
        $this->app->singleton(EventDispatch::class, function ($app): EventDispatch {
            return new EventDispatch([
                $app->make(NotifyListener::class),
            ]);
        });
        // Every rate limit counts per window, so a counter that lost its expiry cannot stick (#2975).
        $this->app->extend(RateLimiter::class, static fn (RateLimiter $limiter): WindowedRateLimiter => WindowedRateLimiter::replacing($limiter));
        $this->app->singleton(WebPushSender::class, MinishlinkWebPushSender::class);
        $this->app->singleton(NotifiedRecipients::class);
        $this->app->bind(MeetVideoFramesGate::class, static fn ($app): MeetVideoFramesGate => new MeetVideoFramesGate(
            $app->make(AppVersion::class)->current(),
            $app->environment('local'),
        ));
    }

    public function boot(): void
    {
        Event::listen(ConnectionEstablished::class, function (ConnectionEstablished $event): void {
            if ($event->connectionName !== 'wgw') {
                return;
            }

            SqliteTextLobStatement::deferOn($event->connection);
        });

        // `/up` is the readiness check; /api/v1/health stays a static liveness check.
        Event::listen(DiagnosingHealth::class, function (): void {
            DB::connection('wgw')->selectOne('SELECT 1');
            if (! is_writable($this->app->make(AppPaths::class)->dataDir())) {
                throw new \RuntimeException('The data directory is not writable.');
            }
        });

        JsonResource::withoutWrapping();

        RtcRoomRateLimiters::register();
        VersionRateLimiters::register();
        MailImageRateLimiters::register();
        VersionCheckpointBodyLimit::register();

        Passport::useClientModel(OauthClient::class);
        Passport::$deviceCodeGrantEnabled = false;
        Passport::tokensCan(McpScopes::descriptions());
        Passport::tokensExpireIn(now()->addHour());
        Passport::refreshTokensExpireIn(now()->addDays(30));
        Passport::authorizationView('mcp.authorize');

        $this->app->make(PassportKeyStore::class)->ensure();

        $subscriber = $this->app->make(McpOAuthSubscriber::class);
        Event::listen(RefreshTokenCreated::class, $subscriber->handleRefreshTokenCreated(...));
        Event::listen(AccessTokenCreated::class, $subscriber->handleAccessTokenCreated(...));

        Event::listen(ProjectCollaboratorRemoved::class, function (ProjectCollaboratorRemoved $removed): void {
            $this->app->make(PrincipalSignalingService::class)->dropFromProjectRoom($removed);
        });

        View::composer('mcp.authorize', function ($view): void {
            $data = $view->getData();
            $client = $data['client'] ?? null;
            $user = $data['user'] ?? null;
            $origin = '';
            $clientId = '';
            $clientName = '';
            if (is_object($client)) {
                $clientId = (string) ($client->id ?? '');
                $clientName = (string) ($client->name ?? '');
                $origin = (string) ($client->cimd_origin ?? '');
                if ($origin === '' && is_array($client->redirect_uris ?? null) && isset($client->redirect_uris[0])) {
                    $origin = McpRedirectUris::originOf((string) $client->redirect_uris[0]);
                }
            }
            $authRequest = request()->hasSession() ? request()->session()->get('authRequest') : null;
            $redirect = McpRedirectUris::consentRedirectUri($client, $authRequest);
            if ($redirect !== null) {
                $this->app->make(CspFormActions::class)->allowRedirectTo($redirect);
            }
            $username = is_object($user) ? (string) ($user->username ?? '') : '';
            $scopes = $data['scopes'] ?? [];
            $view->with([
                'clientOrigin' => $origin !== '' ? $origin : $clientName,
                'clientName' => $clientName,
                'username' => $username,
                'intent' => $this->app->make(ConsentIntent::class)->issue($username, $clientId),
                'scopeCatalog' => McpScopes::descriptions(),
                'scopeGroups' => McpScopes::groupConsentScopes(is_iterable($scopes) ? $scopes : []),
            ]);
        });
    }
}
