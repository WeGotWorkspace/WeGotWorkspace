<?php

declare(strict_types=1);

namespace App\Services\Contacts;

use App\Http\Support\OptimisticConcurrency;
use App\Models\Card;
use App\Models\JmapContactState;
use App\Services\Contacts\Conversion\ConversionSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;
use App\Services\VObject\VCardInPlacePatcher;
use Illuminate\Support\Str;

final class ContactCardMapper
{
    public function __construct(
        private readonly VCardJsContactConverter $converter,
        private readonly ContactMediaBlobResolver $mediaBlobs,
        private readonly ContactMemberResolver $members,
        private readonly JmapContactStateService $contactStates,
    ) {}

    /**
     * Without `$withMedia` the card leaves out `media`, and its inline photos
     * are not stored as blobs: a photo-less first download costs no photo work.
     *
     * @return array<string, mixed>
     */
    public function toContactCard(Card $card, string $addressBookUri, string $username, bool $withMedia = true, ?JmapContactState $stateRow = null): array
    {
        return self::withEmptyVCardParamsAsObjects($this->mapCard($card, $addressBookUri, $username, $withMedia, $stateRow));
    }

    /**
     * A vCardProps tuple is jCard: [name, params, type, value] with params an
     * object (RFC 7095 §3.3). PHP encodes an empty params array as [], so it
     * goes out as {} (#3120).
     *
     * @param  array<string, mixed>  $contact
     * @return array<string, mixed>
     */
    public static function withEmptyVCardParamsAsObjects(array $contact): array
    {
        if (! is_array($contact['vCardProps'] ?? null)) {
            return $contact;
        }
        foreach ($contact['vCardProps'] as $i => $tuple) {
            if (is_array($tuple) && array_key_exists(1, $tuple) && $tuple[1] === []) {
                $contact['vCardProps'][$i][1] = new \stdClass;
            }
        }

        return $contact;
    }

    /**
     * The card as plain PHP arrays, for code that edits it (PUT/PATCH merge
     * onto it) rather than sends it: empty jCard params stay [].
     *
     * @return array<string, mixed>
     */
    public function toPlainContactCard(Card $card, string $addressBookUri, string $username): array
    {
        return $this->mapCard($card, $addressBookUri, $username, true, null);
    }

    /**
     * @return array<string, mixed>
     */
    private function mapCard(Card $card, string $addressBookUri, string $username, bool $withMedia, ?JmapContactState $stateRow): array
    {
        $raw = is_string($card->carddata) ? $card->carddata : (string) $card->carddata;
        $contact = $this->converter->cardFromVCard($raw, 'debug');
        if ($withMedia) {
            $contact = $this->mediaBlobs->exposeBlobsOnRead($username, $contact);
        } else {
            unset($contact['media']);
        }
        $contact = $this->members->apply($username, $contact);
        $contact = self::hydrateDerivedNameFull($contact);

        $contact['id'] = self::cardIdFromUri((string) $card->uri);
        $contact['addressBookIds'] = [$addressBookUri => true];

        $etag = OptimisticConcurrency::formatEtag(is_string($card->etag) ? $card->etag : null);
        if ($etag !== null) {
            $contact['etag'] = $etag;
        }

        $lastModified = (int) ($card->lastmodified ?? 0);
        if ($lastModified > 0) {
            $timestamp = gmdate('Y-m-d\TH:i:s\Z', $lastModified);
            // DB lastmodified is the authoritative modification time; always override
            // any stale REV value that was preserved in the vCard data on a previous write.
            $contact['updated'] = $timestamp;
            if (! isset($contact['created']) || ! is_string($contact['created']) || $contact['created'] === '') {
                $contact['created'] = $timestamp;
            }
        }

        if ($stateRow !== null) {
            // A batched read already fetched (and rotated) the row.
            $contact['state'] = $stateRow->state_token;

            return $contact;
        }

        return $this->contactStates->attachStateToken($username, $contact, $card, $addressBookUri);
    }

    /**
     * API responses should always include a user-facing display name when one can
     * be derived from structured name components.
     *
     * @param  array<string, mixed>  $contact
     * @return array<string, mixed>
     */
    private static function hydrateDerivedNameFull(array $contact): array
    {
        if (! is_array($contact['name'] ?? null)) {
            return $contact;
        }

        $name = $contact['name'];
        if (($name['isOrdered'] ?? false) === false && is_array($name['components'] ?? null)) {
            $name['components'] = self::reorderUnorderedNameComponents($name['components']);
            $contact['name'] = $name;
        }

        $existingFull = trim((string) ($contact['name']['full'] ?? ''));
        if ($existingFull !== '') {
            return $contact;
        }

        $derivedFull = ConversionSupport::deriveFullName($contact);
        if ($derivedFull === '') {
            return $contact;
        }

        $contact['name']['full'] = $derivedFull;

        return $contact;
    }

    /**
     * vCard N stores unordered components in surname/given buckets. For API reads,
     * prefer a stable human-readable order for unordered names.
     *
     * @param  array<int|string, mixed>  $components
     * @return list<array<string, mixed>>
     */
    private static function reorderUnorderedNameComponents(array $components): array
    {
        /** @var array<string, int> $priority */
        $priority = [
            'title' => 0,
            'given' => 1,
            'given2' => 2,
            'surname' => 3,
            'surname2' => 4,
            'generation' => 5,
            'credential' => 6,
        ];

        $decorated = [];
        foreach ($components as $index => $component) {
            if (! is_array($component)) {
                continue;
            }
            $kind = (string) ($component['kind'] ?? '');
            $decorated[] = [
                'priority' => $priority[$kind] ?? 100,
                'index' => (int) $index,
                'component' => $component,
            ];
        }

        usort(
            $decorated,
            static function (array $left, array $right): int {
                if ($left['priority'] === $right['priority']) {
                    return $left['index'] <=> $right['index'];
                }

                return $left['priority'] <=> $right['priority'];
            },
        );

        return array_map(
            static fn (array $item): array => $item['component'],
            $decorated,
        );
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    public function toVCard(string $username, array $payload): string
    {
        $payload = $this->mediaBlobs->resolveBlobsOnWrite($username, $payload);
        $payload = ConversionSupport::syncGroupDisplayName($payload);

        return $this->converter->vCardFromCard($payload);
    }

    /**
     * Applies an edit to the stored vCard in place, so data the JSContact model
     * cannot hold survives (#1418). $baseline is the stored contact as read,
     * normalized the same way as $payload.
     *
     * @param  array<string, mixed>  $payload
     * @param  array<string, mixed>  $baseline
     */
    public function updatedVCard(string $username, Card $card, array $payload, array $baseline): string
    {
        $baseline['id'] = $payload['id'] ?? null;
        $baseline['addressBookIds'] = $payload['addressBookIds'] ?? null;
        $stored = is_string($card->carddata) ? $card->carddata : (string) $card->carddata;

        return VCardInPlacePatcher::patch($stored, $this->toVCard($username, $baseline), $this->toVCard($username, $payload));
    }

    public static function cardIdFromUri(string $uri): string
    {
        return str_ends_with($uri, '.vcf')
            ? substr($uri, 0, -4)
            : $uri;
    }

    public static function cardUriFromId(string $cardId): string
    {
        return str_ends_with($cardId, '.vcf')
            ? $cardId
            : $cardId.'.vcf';
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    public static function generateCardUri(array $payload): string
    {
        $base = ConversionSupport::deriveFullName($payload);
        $slug = strtolower(trim(preg_replace('/[^a-z0-9]+/i', '-', $base) ?? '', '-'));
        if ($slug === '') {
            $slug = 'contact';
        }

        $suffix = substr(str_replace('-', '', (string) Str::uuid()), 0, 8);

        return $slug.'-'.$suffix.'.vcf';
    }
}
