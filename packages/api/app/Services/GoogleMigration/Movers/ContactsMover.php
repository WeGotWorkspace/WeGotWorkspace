<?php

declare(strict_types=1);

namespace App\Services\GoogleMigration\Movers;

use App\Services\GoogleMigration\Google\GoogleWorkspaceReader;
use App\Services\GoogleMigration\Wgw\WgwCollectionWriter;

/**
 * Contacts as Google's own vCards (CardDAV), plus what CardDAV leaves out, from the People
 * API: contact groups become group cards, SIP becomes IMPP, custom fields go into a note (#2930).
 */
final class ContactsMover implements GoogleMover
{
    public function __construct(private readonly GoogleWorkspaceReader $google, private readonly WgwCollectionWriter $wgw) {}

    public function step(MoveStep $step): bool
    {
        $job = $step->job;
        $extras = $this->google->peopleExtras($job->google_email);
        $cards = [];
        $groupMembers = [];
        foreach ($this->google->vcards($job->google_email) as $card) {
            $uid = Slug::icsUid($card['data']);
            if ($uid === null) {
                $step->loss('contact '.basename($card['href']), 'No UID in the vCard.');

                continue;
            }
            $person = $extras['people'][$uid] ?? null;
            $data = $card['data'];
            if (is_array($person)) {
                $data = self::enrich($data, $person);
                foreach ((array) ($person['memberships'] ?? []) as $m) {
                    $group = $m['contactGroupMembership']['contactGroupResourceName'] ?? null;
                    if (is_string($group) && isset($extras['groups'][$group])) {
                        $groupMembers[$group][] = $uid;
                    }
                }
            }
            $cards[] = ['uid' => $uid, 'data' => $data];
        }
        foreach ($extras['groups'] as $resource => $name) {
            $members = $groupMembers[$resource] ?? [];
            $cards[] = ['uid' => 'google-group-'.substr($resource, strrpos($resource, '/') + 1), 'data' => self::groupCard($resource, $name, $members)];
            $step->count('groups');
        }

        $tally = $this->wgw->upsertCards($job->username, $cards);
        $step->count('contacts_created', $tally['created']);
        $step->count('contacts_replaced', $tally['replaced']);
        $step->count('contacts_already_there', $tally['already_there']);
        foreach ($tally['failed'] as $failed) {
            $step->count('contacts_failed');
            $step->loss($failed['item'], $failed['reason']);
        }

        return true;
    }

    /**
     * @param  array<string, mixed>  $person
     */
    public static function enrich(string $vcard, array $person): string
    {
        $add = [];
        foreach ((array) ($person['sipAddresses'] ?? []) as $sip) {
            $value = is_array($sip) ? (string) ($sip['value'] ?? '') : '';
            if ($value !== '' && stripos($vcard, 'sip:'.$value) === false) {
                $add[] = 'IMPP;X-SERVICE-TYPE=SIP:'.(str_starts_with(strtolower($value), 'sip:') ? $value : 'sip:'.$value);
            }
        }
        $custom = [];
        foreach ((array) ($person['userDefined'] ?? []) as $field) {
            if (is_array($field) && is_string($field['key'] ?? null)) {
                $custom[] = $field['key'].': '.(string) ($field['value'] ?? '');
            }
        }
        if ($custom !== []) {
            $add[] = 'NOTE:'.self::escape("Custom fields from Google:\n".implode("\n", $custom));
        }
        if ($add === []) {
            return $vcard;
        }

        return preg_replace('/\r?\nEND:VCARD\s*$/', "\r\n".implode("\r\n", $add)."\r\nEND:VCARD\r\n", rtrim($vcard)."\r\n") ?? $vcard;
    }

    /**
     * @param  list<string>  $members
     */
    private static function groupCard(string $resource, string $name, array $members): string
    {
        $lines = [
            'BEGIN:VCARD',
            'VERSION:3.0',
            'UID:google-group-'.substr($resource, strrpos($resource, '/') + 1),
            'FN:'.self::escape($name),
            'N:'.self::escape($name).';;;;',
            'X-ADDRESSBOOKSERVER-KIND:group',
        ];
        $members = array_values(array_unique($members));
        sort($members);
        foreach ($members as $uid) {
            $lines[] = 'X-ADDRESSBOOKSERVER-MEMBER:urn:uuid:'.$uid;
        }
        $lines[] = 'END:VCARD';

        return implode("\r\n", $lines)."\r\n";
    }

    private static function escape(string $s): string
    {
        return str_replace(['\\', ';', ',', "\r\n", "\n"], ['\\\\', '\;', '\\,', '\\n', '\\n'], $s);
    }
}
