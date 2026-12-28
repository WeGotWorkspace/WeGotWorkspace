<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Principal;
use App\Services\Calendars\CalendarPrincipalAddresses;

/** Maps the labels and addresses a notification row stored to local usernames. */
final class NotificationUsernames
{
    public function __construct(private readonly CalendarPrincipalAddresses $addresses) {}

    /**
     * Usernames by the display name a row stored: one user whose display
     * name it is; else the user whose username it is (a label falls back to
     * the username when the display name is empty). No single match: left out.
     *
     * @param  list<string>  $labels
     * @return array<string, string> username by label
     */
    public function byDisplayName(array $labels): array
    {
        $labels = array_values(array_unique(array_filter(array_map('trim', $labels), static fn (string $label): bool => $label !== '')));
        if ($labels === []) {
            return [];
        }
        /** @var array<string, list<string>> $byName */
        $byName = [];
        foreach (Principal::query()
            ->where('uri', 'like', 'principals/%')
            ->where('uri', 'not like', 'principals/groups/%')
            ->whereIn('displayname', $labels)
            ->get(['uri', 'displayname']) as $principal) {
            $username = NotificationRowFacts::usernameOf((string) $principal->uri);
            if ($username !== null) {
                $byName[trim((string) $principal->displayname)][] = $username;
            }
        }
        $out = [];
        $rest = [];
        foreach ($labels as $label) {
            $found = array_values(array_unique($byName[$label] ?? []));
            if (count($found) === 1) {
                $out[$label] = $found[0];
            } elseif ($found === []) {
                $rest[] = $label;
            }
        }
        if ($rest !== []) {
            foreach (Principal::query()
                ->whereIn('uri', array_map(static fn (string $label): string => 'principals/'.strtolower($label), $rest))
                ->get(['uri', 'displayname']) as $principal) {
                $username = NotificationRowFacts::usernameOf((string) $principal->uri);
                if ($username !== null && trim((string) $principal->displayname) === '') {
                    foreach ($rest as $label) {
                        if (strtolower($label) === $username) {
                            $out[$label] = $username;
                        }
                    }
                }
            }
        }

        return $out;
    }

    /**
     * Local usernames for calendar addresses (`mailto:`); groups and outside
     * addresses are left out.
     *
     * @param  list<string>  $addresses
     * @return array<string, string> username by address as given
     */
    public function forAddresses(array $addresses): array
    {
        if ($addresses === []) {
            return [];
        }
        $out = [];
        foreach ($this->addresses->principalUrisForMailtos($addresses) as $address => $uri) {
            $username = $uri === null ? null : NotificationRowFacts::usernameOf($uri);
            if ($username !== null) {
                $out[(string) $address] = $username;
            }
        }

        return $out;
    }
}
