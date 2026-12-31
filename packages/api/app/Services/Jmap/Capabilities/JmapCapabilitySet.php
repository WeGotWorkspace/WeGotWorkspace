<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodDispatcher;

/**
 * The enabled JMAP capability set for the current request: which URNs the
 * batch endpoint accepts in `using`, and how the Session resource advertises
 * them. Derived — never hardcoded — from two sources:
 *
 *  1. the dispatcher's registered methods (a URN with no registered methods
 *     is never supported, so the two can't drift — except a methodless
 *     extension capability, which only changes existing methods), and
 *  2. each domain provider's feature gate (a gated-off domain drops out of
 *     the session document and `using` in the same request).
 *
 * The session `state` is derived from the enabled URN set: RFC 8620 §2 only
 * requires it to change whenever the session document changes, which for a
 * static-per-configuration document is exactly a capability-set change.
 */
final class JmapCapabilitySet
{
    /**
     * Domain capability providers; new envelope domains append their
     * provider class here (and their methods to JmapMethodDispatcher::METHODS).
     *
     * @var list<class-string<JmapCapabilityProviderInterface>>
     */
    public const PROVIDERS = [
        CalendarsCapabilityProvider::class,
        ContactsCapabilityProvider::class,
        TasksCapabilityProvider::class,
        FilesCapabilityProvider::class,
        FileShareCapabilityProvider::class,
        NotesCapabilityProvider::class,
        ProjectsCapabilityProvider::class,
        ChatCapabilityProvider::class,
        ThreadsCapabilityProvider::class,
        AvailabilityCapabilityProvider::class,
        CalendarInboxCapabilityProvider::class,
        CalendarSettingsCapabilityProvider::class,
        TeamsCapabilityProvider::class,
        MailCapabilityProvider::class,
        MailIetfCapabilityProvider::class,
        SubmissionCapabilityProvider::class,
        NotificationsCapabilityProvider::class,
        BlobCapabilityProvider::class,
        BlobAssemblyCapabilityProvider::class,
        QuotaCapabilityProvider::class,
        VersionsCapabilityProvider::class,
        FileNodeVersionCheckCapabilityProvider::class,
        FileNodeClientModifiedCapabilityProvider::class,
        FileNodeShareFlagsCapabilityProvider::class,
        FileNodeTreeCapabilityProvider::class,
        FileNodeStarsCapabilityProvider::class,
        DriveContextCapabilityProvider::class,
        NativeClientCapabilityProvider::class,
        AccountSecurityCapabilityProvider::class,
        SettingsCapabilityProvider::class,
        AdminCapabilityProvider::class,
    ];

    /** @var list<JmapCapabilityProviderInterface> */
    private array $providers;

    /** @var list<string> URNs this copy leaves out (an external user's set, Epic #2840) */
    private array $excluded = [];

    /**
     * Resolved from self::PROVIDERS by the container binding in
     * WgwServiceProvider — autowiring cannot construct a provider list.
     *
     * @param  list<JmapCapabilityProviderInterface>  $providers
     */
    public function __construct(
        private readonly JmapMethodDispatcher $dispatcher,
        array $providers,
    ) {
        $this->providers = $providers;
    }

    /**
     * The same set without these capabilities: they leave the Session and `using` together, so a
     * call that names one is `unknownCapability`.
     *
     * @param  list<string>  $urns
     */
    public function without(array $urns): self
    {
        if ($urns === []) {
            return $this;
        }
        $copy = clone $this;
        $copy->excluded = array_values(array_unique([...$this->excluded, ...$urns]));

        return $copy;
    }

    /**
     * URNs accepted in `using` (RFC 8620 §3.3): core plus every enabled
     * domain that actually has registered methods, plus the method-list URN
     * (JmapCliHints::URN) the Session advertises.
     *
     * @return list<string>
     */
    public function supportedUrns(): array
    {
        // The method list is advertised in the Session, so `using` accepts it (RFC 8620 §3.3).
        return [...$this->domainUrns(), JmapCliHints::URN];
    }

    /**
     * Core plus every enabled domain: the capabilities that own methods.
     *
     * @return list<string>
     */
    private function domainUrns(): array
    {
        $urns = [JmapCapabilities::CORE];
        foreach ($this->enabledProviders() as $provider) {
            $urns[] = $provider->urn();
        }

        return $urns;
    }

    /**
     * The vendor session capability `https://wegotworkspace.org/jmap/methods`:
     * the methods this session can call (only for advertised URNs), and
     * naming hints for the CLI, the JMAP twin of `x-wgw-cli` in openapi.json.
     *
     * @return array{methods: array<string, string>, cli: array<string, array<string, mixed>>}
     */
    public function methodList(): array
    {
        $urns = $this->domainUrns();
        $methods = array_filter(
            $this->dispatcher->methodCapabilities(),
            fn (string $urn): bool => in_array($urn, $urns, true),
        );

        return ['methods' => $methods, 'cli' => JmapCliHints::TYPES];
    }

    /**
     * Session-level `capabilities` map (RFC 8620 §2).
     *
     * @return array<string, mixed>
     */
    public function sessionCapabilities(): array
    {
        $capabilities = [JmapCapabilities::CORE => JmapCapabilities::coreCapability()];
        foreach ($this->enabledProviders() as $provider) {
            $capabilities[$provider->urn()] = $provider->sessionCapability();
        }
        $capabilities[JmapCliHints::URN] = $this->methodList();

        return $capabilities;
    }

    /**
     * Account-level `accountCapabilities` map for the (single) account. An
     * empty capability is the empty JSON object (RFC 9425 §2.1, RFC 9404),
     * never `[]`. With an account, a provider whose object depends on the
     * account answers for that account.
     *
     * @return array<string, array<string, mixed>|object>
     */
    public function accountCapabilities(?string $accountId = null): array
    {
        $capabilities = [];
        foreach ($this->enabledProviders() as $provider) {
            $capability = $accountId !== null && $provider instanceof JmapAccountCapabilityProviderInterface
                ? $provider->accountCapabilityFor($accountId)
                : $provider->accountCapability();
            $capabilities[$provider->urn()] = $capability === [] ? new \stdClass : $capability;
        }

        return $capabilities;
    }

    /**
     * `primaryAccounts` map: every advertised capability URN (core included)
     * points at the principal's single account.
     *
     * @return array<string, string>
     */
    public function primaryAccounts(string $accountId): array
    {
        $accounts = [];
        foreach ($this->supportedUrns() as $urn) {
            $accounts[$urn] = $accountId;
        }

        return $accounts;
    }

    /**
     * Top-level session state: the SESSION_STATE document version plus a
     * digest of the enabled URN set, so toggling a domain feature gate is a
     * session change the client can observe (onSessionStateChange → refetch).
     */
    public function sessionState(): string
    {
        $urns = $this->supportedUrns();
        sort($urns);

        return JmapCapabilities::SESSION_STATE.';'.substr(sha1(implode('|', $urns)), 0, 8);
    }

    /**
     * @return list<JmapCapabilityProviderInterface>
     */
    private function enabledProviders(): array
    {
        $registered = $this->dispatcher->capabilityUrns();

        return array_values(array_filter(
            $this->providers,
            fn (JmapCapabilityProviderInterface $provider): bool => $provider->isEnabled()
                && ! in_array($provider->urn(), $this->excluded, true)
                && ($provider instanceof JmapMethodlessCapabilityProviderInterface
                    || in_array($provider->urn(), $registered, true)),
        ));
    }
}
