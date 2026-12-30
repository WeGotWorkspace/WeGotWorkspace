<?php

declare(strict_types=1);

namespace App\Services\Mail\Discovery;

use App\Services\Mail\MailServerSettings;
use App\Support\Net\FetchDeadline;
use Illuminate\Support\Facades\Log;

/**
 * Finds and signs in to the IMAP and SMTP servers of an address with only the
 * address and its password (#401 connect dialog). Candidates come from
 * {@see MailCandidateSources}, or from the two host names the user typed. Each
 * server is tried with the full address as login, then with the local part.
 *
 * One attempt stays inside {@see self::BUDGET_SECONDS} and {@see self::MAX_PROBES}
 * logins. Before any login the candidates' ports are checked all at once
 * ({@see MailLoginProbe::reachable()}), so hosts that drop mail ports cost one
 * short wait instead of a timeout each, and the password only goes to servers
 * that answer. A server that answers and refuses the password ends the search:
 * trying more servers would only send the same password to more places. Each
 * attempt logs how long every source took (`mail.discovery`, no address, host
 * or password).
 */
final class MailDiscovery
{
    public const BUDGET_SECONDS = 20.0;

    public const MAX_PROBES = 12;

    /** Longest single login attempt; less when the budget is nearly spent. */
    private const PROBE_SECONDS = 6.0;

    /** No probe starts with less budget left than this. */
    private const MIN_PROBE_SECONDS = 1.5;

    /** The longest wait for the ports of one list of candidates, checked at once. */
    private const REACH_SECONDS = 2.5;

    /** @var array{imap: ?MailServerCandidate, smtp: ?MailServerCandidate} first candidates with an open port */
    private array $firstOpen = ['imap' => null, 'smtp' => null];

    /** @var list<array{source: string, ms: int, open: int}> */
    private array $stages = [];

    private float $mark = 0.0;

    /** Candidates with an open port in the last check, for the stage log. */
    private int $lastOpen = 0;

    private int $probes = 0;

    /** @var array<string, true> hosts that did not resolve or are not allowed */
    private array $deadHosts = [];

    /** @var array<string, true> servers already tried, by kind and address */
    private array $tried = [];

    private FetchDeadline $deadline;

    public function __construct(
        private readonly MailCandidateSources $sources,
        private readonly MailLoginProbe $probe,
    ) {
        $this->deadline = FetchDeadline::in(self::BUDGET_SECONDS);
    }

    /** Step 1: from the address alone. */
    public function discover(string $email, #[\SensitiveParameter] string $password): MailDiscoveryResult
    {
        $this->reset();

        return $this->search($email, $password, $this->sources->for($email, $this->deadline), true);
    }

    /** Step 2: the usual ports and TLS modes on the two host names the user typed. */
    public function onHosts(string $email, #[\SensitiveParameter] string $password, string $imapHost, string $smtpHost): MailDiscoveryResult
    {
        $this->reset();

        return $this->search($email, $password, [MailCandidateSources::onHosts($imapHost, $smtpHost)], false);
    }

    /** @param  iterable<MailCandidateSet>  $sets */
    private function search(string $email, #[\SensitiveParameter] string $password, iterable $sets, bool $guessSmtp): MailDiscoveryResult
    {
        $firstImap = null;
        $found = null;
        $smtpPool = [];
        $provider = null;
        foreach ($sets as $set) {
            $this->stage('lookup '.$set->source);
            if ($set->provider !== null && ! $set->provider->passwordLogin) {
                // The password would only be refused: it is not sent there at all.
                return $this->done(new MailDiscoveryResult(MailDiscoveryResult::NOT_SUPPORTED, null, null, $set->provider));
            }
            $firstImap ??= $set->imap[0] ?? null;
            $provider ??= $set->provider;
            $attempt = $this->firstLogin('imap', $set->imap, $email, $password, null);
            $this->stage('imap '.$set->source);
            if ($attempt['result'] === MailLoginProbe::OK) {
                $found = $attempt;
                $smtpPool = [...$set->smtp, ...$smtpPool];
                break;
            }
            $smtpPool = [...$smtpPool, ...$set->smtp];
            if ($attempt['result'] === MailLoginProbe::AUTH_FAILED) {
                $provider ??= $this->sources->provider($email);

                return $this->done(new MailDiscoveryResult(
                    match (true) {
                        $provider !== null && ! $provider->passwordLogin => MailDiscoveryResult::NOT_SUPPORTED,
                        $provider?->appPasswordHelpUrl !== null => MailDiscoveryResult::APP_PASSWORD,
                        default => MailDiscoveryResult::AUTH_FAILED,
                    },
                    $attempt['candidate'],
                    $smtpPool[0] ?? null,
                    $provider,
                ));
            }
            if (! $this->canProbe()) {
                break;
            }
        }
        if ($found === null || $found['candidate'] === null || $found['login'] === null) {
            // Step 2 starts from servers that answered, when any did.
            return $this->done(new MailDiscoveryResult(
                MailDiscoveryResult::NOT_FOUND,
                $this->firstOpen['imap'] ?? $firstImap,
                $this->firstReachable($this->unique($smtpPool)) ?? $smtpPool[0] ?? null,
                $provider,
            ));
        }
        $imap = $found['candidate'];
        $login = $found['login'];
        if ($guessSmtp) {
            $smtpPool = [...$smtpPool, ...MailCandidateSources::guesses(MailDomain::split($email)[1])->smtp];
        }
        $smtpPool = $this->unique($smtpPool);
        $sent = $this->firstLogin('smtp', $smtpPool, $email, $password, $login);
        $this->stage('smtp');
        $foundImap = new MailServerCandidate($imap->host, $imap->port, $imap->security, $login);
        if ($sent['result'] !== MailLoginProbe::OK || $sent['candidate'] === null || $sent['login'] === null) {
            return $this->done(new MailDiscoveryResult(
                MailDiscoveryResult::NOT_FOUND,
                $foundImap,
                $sent['candidate'] ?? $this->firstOpen['smtp'] ?? $smtpPool[0] ?? null,
                $provider,
            ));
        }
        $smtp = $sent['candidate'];

        return $this->done(new MailDiscoveryResult(
            MailDiscoveryResult::CONNECTED,
            $foundImap,
            new MailServerCandidate($smtp->host, $smtp->port, $smtp->security, $sent['login']),
            $provider,
            new MailServerSettings($imap->host, $imap->port, $imap->security, $login, $password),
            new MailServerSettings($smtp->host, $smtp->port, $smtp->security, $sent['login'], $password),
        ));
    }

    /**
     * The first candidate that signs in. Stops at a server that answered and refused
     * every login, and when the budget runs out.
     *
     * @param  'imap'|'smtp'  $kind
     * @param  list<MailServerCandidate>  $candidates
     * @return array{result: string, candidate: ?MailServerCandidate, login: ?string}
     */
    private function firstLogin(string $kind, array $candidates, string $email, #[\SensitiveParameter] string $password, ?string $preferred): array
    {
        $refused = null;
        $candidates = array_values(array_filter(
            $candidates,
            fn (MailServerCandidate $candidate): bool => ! isset($this->deadHosts[$candidate->host]) && ! isset($this->tried[$kind.' '.$candidate->key()]),
        ));
        $open = $candidates === [] ? [] : $this->probe->reachable($candidates, $this->reachSeconds());
        $this->lastOpen = count($open);
        $this->firstOpen[$kind] ??= $open[0] ?? null;
        foreach ($candidates as $candidate) {
            if (! in_array($candidate, $open, true)) {
                // Nobody listens there: no login, and not again in this attempt.
                $this->tried[$kind.' '.$candidate->key()] = true;
            }
        }
        foreach ($open as $candidate) {
            if (isset($this->deadHosts[$candidate->host])) {
                continue;
            }
            $this->tried[$kind.' '.$candidate->key()] = true;
            $answered = false;
            foreach ($this->logins($candidate, $email, $preferred) as $login) {
                if (! $this->canProbe()) {
                    return ['result' => $refused !== null ? MailLoginProbe::AUTH_FAILED : MailLoginProbe::UNREACHABLE, 'candidate' => $refused, 'login' => null];
                }
                $this->probes++;
                $settings = new MailServerSettings($candidate->host, $candidate->port, $candidate->security, $login, $password);
                $seconds = min(self::PROBE_SECONDS, $this->deadline->remaining());
                $result = $kind === 'imap' ? $this->probe->imap($settings, $seconds) : $this->probe->smtp($settings, $seconds);
                if ($result === MailLoginProbe::OK) {
                    return ['result' => MailLoginProbe::OK, 'candidate' => $candidate, 'login' => $login];
                }
                if ($result === MailLoginProbe::UNRESOLVED || $result === MailLoginProbe::NOT_ALLOWED) {
                    $this->deadHosts[$candidate->host] = true;
                }
                if ($result !== MailLoginProbe::AUTH_FAILED) {
                    break;
                }
                $answered = true;
            }
            if ($answered) {
                // IMAP stops here; a sending server may still take the login on another port.
                $refused ??= $candidate;
                if ($kind === 'imap') {
                    return ['result' => MailLoginProbe::AUTH_FAILED, 'candidate' => $candidate, 'login' => null];
                }
            }
        }

        return ['result' => $refused !== null ? MailLoginProbe::AUTH_FAILED : MailLoginProbe::UNREACHABLE, 'candidate' => $refused, 'login' => null];
    }

    /** @return list<string> */
    private function logins(MailServerCandidate $candidate, string $email, ?string $preferred): array
    {
        if ($candidate->username !== null) {
            return [$candidate->username];
        }
        $local = MailDomain::split($email)[0];

        return array_values(array_unique(array_filter([$preferred, $email, $local], static fn (?string $login): bool => $login !== null && $login !== '')));
    }

    /**
     * @param  list<MailServerCandidate>  $candidates
     * @return list<MailServerCandidate>
     */
    private function unique(array $candidates): array
    {
        $seen = [];
        $out = [];
        foreach ($candidates as $candidate) {
            if (! isset($seen[$candidate->key()])) {
                $seen[$candidate->key()] = true;
                $out[] = $candidate;
            }
        }

        return $out;
    }

    /** @param  list<MailServerCandidate>  $candidates */
    private function firstReachable(array $candidates): ?MailServerCandidate
    {
        if ($candidates === [] || ! $this->deadline->allows(self::MIN_PROBE_SECONDS)) {
            return null;
        }

        return $this->probe->reachable(array_slice($candidates, 0, 8), $this->reachSeconds())[0] ?? null;
    }

    private function reachSeconds(): float
    {
        return max(0.1, min(self::REACH_SECONDS, $this->deadline->remaining()));
    }

    /** Ends the current stage: how long it took since the last one. */
    private function stage(string $name): void
    {
        $now = microtime(true);
        $this->stages[] = ['source' => $name, 'ms' => (int) round(($now - $this->mark) * 1000), 'open' => $this->lastOpen];
        $this->mark = $now;
        $this->lastOpen = 0;
    }

    private function done(MailDiscoveryResult $result): MailDiscoveryResult
    {
        Log::info('mail.discovery', [
            'outcome' => $result->outcome,
            'logins' => $this->probes,
            'ms' => (int) round((self::BUDGET_SECONDS - $this->deadline->remaining()) * 1000),
            'stages' => $this->stages,
        ]);

        return $result;
    }

    private function canProbe(): bool
    {
        return $this->probes < self::MAX_PROBES && $this->deadline->allows(self::MIN_PROBE_SECONDS);
    }

    private function reset(): void
    {
        $this->probes = 0;
        $this->deadHosts = [];
        $this->tried = [];
        $this->firstOpen = ['imap' => null, 'smtp' => null];
        $this->stages = [];
        $this->mark = microtime(true);
        $this->deadline = FetchDeadline::in(self::BUDGET_SECONDS);
    }
}
