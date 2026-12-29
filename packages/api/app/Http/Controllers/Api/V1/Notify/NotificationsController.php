<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Notify;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Requests\Api\V1\NotificationIdBatchRequest;
use App\Http\Resources\Api\V1\NotificationResource;
use App\Services\Notify\NotificationInboxService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;

/**
 * Deprecated (2026-12-28): the web app reads and changes the inbox over JMAP
 * (urn:wgw:jmap:notifications; Notification/query, get, set, localAck). The
 * routes stay for older clients and the outside sign-in probe, and every
 * answer carries `Deprecation` (RFC 9745) and a `Link` to the JMAP endpoint.
 */
final class NotificationsController
{
    /** 2026-12-28T00:00:00Z, sent as an RFC 9745 structured Date. */
    public const DEPRECATED_AT = 1798416000;

    public function __construct(private readonly NotificationInboxService $inbox) {}

    /**
     * @template T of Response|JsonResponse
     *
     * @param  T  $response
     * @return T
     */
    private static function deprecated(Response|JsonResponse $response): Response|JsonResponse
    {
        $response->headers->set('Deprecation', '@'.self::DEPRECATED_AT);
        $response->headers->set('Link', '</api/v1/jmap>; rel="successor-version"');

        return $response;
    }

    public function index(Request $request): JsonResponse
    {
        $request->validate(['unread' => ['sometimes', 'in:true,false,1,0']]);
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $unreadOnly = $request->boolean('unread');
        $payload = $this->inbox->list($principal['username'], $unreadOnly);

        return self::deprecated(response()->json([
            'list' => NotificationResource::collection(collect($payload['list']))->resolve(),
            'unreadCount' => $payload['unreadCount'],
        ]));
    }

    public function ack(Request $request, string $id): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return self::deprecated((new NotificationResource(
            $this->inbox->ack($principal['username'], $id),
        ))->response());
    }

    /** Mark many rows read in one request (#2154); see {@see NotificationInboxService::ackMany}. */
    public function ackBatch(NotificationIdBatchRequest $request): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $this->inbox->ackMany($principal['username'], $request->ids());

        return self::deprecated(response()->noContent());
    }

    public function ackLocal(Request $request, string $id): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $this->inbox->ackLocalDelivery($principal['username'], $id);

        return self::deprecated(response()->noContent());
    }

    public function ackLocalBatch(NotificationIdBatchRequest $request): Response
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $this->inbox->ackLocalDeliveries($principal['username'], $request->ids());

        return self::deprecated(response()->noContent());
    }
}
