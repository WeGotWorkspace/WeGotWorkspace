<?php

declare(strict_types=1);

namespace App\Http\Controllers\Api\V1\Jmap;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Http\Support\JmapProblem;
use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\Blobs\StorageFullException;
use App\Services\Jmap\Capabilities\JmapCapabilitySet;
use App\Services\Jmap\Guest\GuestJmapGateway;
use App\Services\Jmap\Guest\GuestUploadGate;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;
use App\Services\Mail\Jmap\MailSessionAccounts;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * JMAP batch API endpoint (RFC 8620 §3).
 *
 * Always returns HTTP 200 for structurally valid batches — individual method
 * failures travel as `error` invocations inside methodResponses. Non-2xx is
 * reserved for request-level errors (§3.6.1): malformed JSON, a body that is
 * not a Request object, unsupported capabilities, and size limits.
 *
 * `handleGuest` is the same endpoint for a guest upload account (#1715):
 * the gate re-checks the share first, and the guest dispatcher knows only
 * the methods an upload needs.
 */
final class JmapApiController
{
    public function __construct(
        private readonly JmapMethodDispatcher $dispatcher,
        private readonly JmapCapabilitySet $capabilities,
        private readonly GuestJmapGateway $guest,
        private readonly GuestUploadGate $guestGate,
        private readonly AdminJmapGate $gate,
        private readonly MailSessionAccounts $mail,
    ) {}

    public function handle(Request $request): JsonResponse
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        $username = (string) $principal['username'];
        // An external user's Session has no Mail, Contacts or Availability (Epic #2840), and only
        // an admin's has the admin capability (#3230).
        $capabilities = $this->capabilities->without($this->gate->excludedJmapCapabilities($username));

        return $this->run($request, $this->dispatcher, $capabilities, $username, $this->mail->sessionState($capabilities, $username));
    }

    public function handleGuest(Request $request): JsonResponse
    {
        $account = $this->guestGate->open($request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE));

        return $this->run($request, $this->guest->dispatcher, $this->guest->capabilities, $account->accountId, $this->guest->capabilities->sessionState());
    }

    private function run(Request $request, JmapMethodDispatcher $dispatcher, JmapCapabilitySet $capabilities, string $accountId, string $sessionState): JsonResponse
    {
        $content = $request->getContent();
        if (strlen($content) > JmapCapabilities::coreCapability()['maxSizeRequest']) {
            return $this->limitProblem('maxSizeRequest', 'Request body exceeds maxSizeRequest.');
        }

        $body = json_decode($content, true);
        if (! is_array($body)) {
            return $this->problem('urn:ietf:params:jmap:error:notJSON', 400, 'Request body is not valid JSON.');
        }

        $using = $body['using'] ?? null;
        if (! is_array($using) || $using === [] || ! array_is_list($using)) {
            return $this->problem('urn:ietf:params:jmap:error:notRequest', 400, 'using must be a non-empty array of capability URIs.');
        }
        // Derived from registered methods + feature gates, never hardcoded:
        // a gated-off domain is unknownCapability here and absent from the
        // Session resource in the same request.
        $supported = $capabilities->supportedUrns();
        foreach ($using as $capability) {
            if (! is_string($capability) || ! in_array($capability, $supported, true)) {
                return $this->problem('urn:ietf:params:jmap:error:unknownCapability', 400, sprintf('Unsupported capability: %s.', is_string($capability) ? $capability : gettype($capability)));
            }
        }

        $methodCalls = $body['methodCalls'] ?? null;
        if (! is_array($methodCalls) || ! array_is_list($methodCalls)) {
            return $this->problem('urn:ietf:params:jmap:error:notRequest', 400, 'methodCalls must be an array of method invocations.');
        }
        if (count($methodCalls) > JmapCapabilities::MAX_CALLS_IN_REQUEST) {
            return $this->limitProblem('maxCallsInRequest', 'Too many method calls in one request.');
        }
        foreach ($methodCalls as $invocation) {
            if (! $this->isInvocation($invocation)) {
                return $this->problem('urn:ietf:params:jmap:error:notRequest', 400, 'Each method call must be a [name, arguments, callId] triple.');
            }
        }

        try {
            $responses = $dispatcher->dispatch($accountId, $using, $methodCalls);
        } catch (StorageFullException) {
            return JmapProblem::insufficientStorage();
        }

        // No cache may keep a batch: answers carry private data, and some carry a secret
        // shown once (a confidential FederationClient's `clientSecret`, #3232).
        return response()->json([
            'methodResponses' => $responses,
            'sessionState' => $sessionState,
        ])->header('Cache-Control', 'no-store, private');
    }

    private function isInvocation(mixed $invocation): bool
    {
        if (! is_array($invocation) || ! array_is_list($invocation) || count($invocation) !== 3) {
            return false;
        }
        [$name, $args, $callId] = $invocation;

        return is_string($name) && $name !== ''
            && is_array($args) && ($args === [] || ! array_is_list($args))
            && is_string($callId);
    }

    /** @param array<string, mixed> $extra */
    private function problem(string $type, int $status, string $detail, array $extra = []): JsonResponse
    {
        return response()
            ->json(array_merge(['type' => $type, 'status' => $status, 'detail' => $detail], $extra), $status)
            ->header('Content-Type', 'application/problem+json');
    }

    private function limitProblem(string $limit, string $detail): JsonResponse
    {
        return $this->problem('urn:ietf:params:jmap:error:limit', 400, $detail, ['limit' => $limit]);
    }
}
