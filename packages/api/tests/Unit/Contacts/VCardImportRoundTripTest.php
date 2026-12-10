<?php

declare(strict_types=1);

namespace Tests\Unit\Contacts;

use App\Services\Contacts\Conversion\ContactCardVcfImportSupport;
use App\Services\Contacts\Conversion\VCardJsContactConverter;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;
use Sabre\VObject\Property;
use Sabre\VObject\Reader;

/**
 * The round-trip half of the quality gate for the client-side vCard reader (Epic #2388).
 *
 * vCard -> JSContact -> vCard, then every property of the ORIGINAL is looked up in the result,
 * field by field. Because the client reader produces byte-identical JSContact (the golden compare),
 * proving this on the server's writer proves it for the client reader's output too.
 *
 * A property that does not come back is a failure, unless `tests/fixtures/contacts-import/
 * golden-allowlist.json` lists it under `roundTripLoss` (uid or `*`, a regex over the canonical property,
 * and a reason). Entries that match nothing fail too. (Properties the converter
 * cannot map are written to `vCardProps` and come back verbatim, so they pass by construction.)
 *
 * What is NOT counted as a loss, because it carries no data (the normalisations of `canonical`):
 * property id / folding / parameter order and case / `TYPE=INTERNET|VOICE` defaults / `VALUE`
 * defaults / transport params (ENCODING, CHARSET) / trailing empty components / surrounding blanks /
 * the position of an ADR component (compared as the set of its non-empty values) / the case of KIND and
 * its default `individual` / `data:` URI vs inline binary for pictures.
 */
final class VCardImportRoundTripTest extends TestCase
{
    /** Parameters that only describe transport or defaults. */
    private const IGNORED_PARAMS = ['PROP-ID', 'ENCODING', 'CHARSET', 'VALUE', 'PID'];

    /** @return iterable<string, array{string}> */
    public static function fixtures(): iterable
    {
        foreach (VCardImportGoldenTest::FIXTURES as $name) {
            yield $name => [$name];
        }
    }

    /** @return array<string, mixed> */
    private static function allowlist(): array
    {
        $json = file_get_contents(__DIR__.'/../../fixtures/contacts-import/golden-allowlist.json');
        self::assertIsString($json);

        return json_decode($json, true, 512, JSON_THROW_ON_ERROR);
    }

    /** @return list<string> the canonical form of every property that carries data */
    private static function canonicalProperties(string $vcf): array
    {
        $object = Reader::read($vcf);
        $rows = [];
        $lists = [];
        foreach ($object->children() as $property) {
            if (! $property instanceof Property) {
                continue;
            }
            $name = strtoupper($property->name);
            if ($name === 'VERSION' || $name === 'PRODID' || $name === 'X-ABLABEL') {
                continue; // version is rewritten by design; labels are checked through their owner below
            }
            if ($name === 'NICKNAME' || $name === 'CATEGORIES') {
                // A list value may be one property or several: compare the set of its values.
                foreach ($property->getJsonValue() as $listed) {
                    if (trim((string) $listed) !== '') {
                        $lists[$name][trim((string) $listed)] = true;
                    }
                }

                continue;
            }
            $row = self::canonical($property);
            if ($row !== null) {
                $rows[] = $row;
            }
        }
        foreach ($lists as $name => $values) {
            $values = array_keys($values);
            sort($values);
            $rows[] = $name.' [] '.json_encode($values, JSON_UNESCAPED_UNICODE);
        }
        sort($rows);

        return $rows;
    }

    private static function canonical(Property $property): ?string
    {
        $name = strtoupper($property->name);
        $params = [];
        foreach ($property->parameters() as $paramName => $param) {
            $paramName = strtoupper((string) $paramName);
            if (in_array($paramName, self::IGNORED_PARAMS, true)) {
                continue;
            }
            $values = [];
            foreach ($param->getParts() as $part) {
                foreach (explode(',', (string) $part) as $one) { // `TYPE="a,b"` and `TYPE=a,b` are the same
                    $values[] = strtoupper(trim($one));
                }
            }
            if ($paramName === 'TYPE') {
                $values = array_values(array_filter($values, static fn (string $v): bool => ! in_array($v, ['INTERNET', 'VOICE'], true)));
                if (in_array('PREF', $values, true)) {
                    $params['PREF'] = ['1'];
                    $values = array_values(array_diff($values, ['PREF']));
                }
            }
            if ($paramName === 'GEO') {
                $values = array_map(static fn (string $v): string => (string) preg_replace('/^GEO:/i', '', $v), $values);
            }
            sort($values);
            if ($values !== []) {
                $params[$paramName] = $values;
            }
        }
        ksort($params);

        $value = $property->getJsonValue();
        $flat = [];
        array_walk_recursive($value, static function ($v) use (&$flat): void {
            // The raw original may hold Latin-1 quoted-printable bytes; the converter reads them as Windows-1252.
            $text = is_string($v) && ! mb_check_encoding($v, 'UTF-8') ? mb_convert_encoding($v, 'UTF-8', 'Windows-1252') : $v;
            $flat[] = is_string($text) ? trim($text) : (string) $text;
        });
        if (array_filter($flat, static fn (string $v): bool => $v !== '') === [] && $params === []) {
            return null; // an empty value carries no data
        }
        if ($name === 'KIND') {
            $flat = array_map('strtolower', $flat);
            if ($flat === ['individual']) {
                return null; // the default kind is not written
            }
        }
        if ($name === 'MEMBER') {
            $flat = array_map(static fn (string $v): string => (string) preg_replace('/^urn:uuid:/i', '', $v), $flat);
        }
        if (in_array($name, ['PHOTO', 'LOGO', 'SOUND'], true) && count($flat) === 1) {
            // `data:` URI, base64 text and 3.0 inline binary are one picture: compare the bytes.
            $text = (string) preg_replace('/^data:[^,]*,/i', '', $flat[0]);
            $bytes = base64_decode(str_replace(["\r", "\n", ' '], '', $text), true);
            $flat = [$bytes !== false && ! str_starts_with($flat[0], 'http') ? 'bytes:'.sha1($bytes) : $flat[0]];
            unset($params['MEDIATYPE'], $params['TYPE']);
        }
        if ($name === 'GEO') {
            $flat = array_map('trim', explode(',', (string) preg_replace('/^geo:/i', '', str_replace(';', ',', implode(',', $flat)))));
        }
        if ($name === 'ADR') {
            $flat = array_values(array_filter($flat, static fn (string $v): bool => $v !== ''));
            sort($flat);
        } elseif ($name === 'N' || $name === 'ORG') {
            while ($flat !== [] && end($flat) === '') {
                array_pop($flat);
            }
        }

        return $name.' '.json_encode($params).' '.json_encode($flat, JSON_UNESCAPED_UNICODE);
    }

    /** @return list<string> */
    public static function roundTripMissing(string $block): array
    {
        $converter = new VCardJsContactConverter;
        $card = $converter->cardFromVCard($block);
        $back = $converter->vCardFromCard($card);

        return array_values(array_diff(self::canonicalProperties($block), self::canonicalProperties($back)));
    }

    #[DataProvider('fixtures')]
    public function test_every_property_of_the_original_comes_back(string $name): void
    {
        $vcf = file_get_contents(__DIR__.'/../../fixtures/contacts-import/'.$name.'.vcf');
        self::assertIsString($vcf);
        $entries = array_values(array_filter(self::allowlist()['roundTripLoss'], static fn (array $e): bool => $e['fixture'] === $name));
        $used = array_fill(0, count($entries), false);
        $failures = [];
        $cards = 0;
        foreach (ContactCardVcfImportSupport::splitVcards($vcf) as $block) {
            try {
                $missing = self::roundTripMissing($block);
            } catch (\Throwable) {
                continue; // the server rejects this card; the golden test owns it
            }
            $cards++;
            $uid = (string) (Reader::read($block)->UID ?? '');
            foreach ($missing as $property) {
                $matched = false;
                foreach ($entries as $i => $entry) {
                    if (($entry['uid'] === '*' || $entry['uid'] === $uid) && preg_match('/'.$entry['property'].'/u', $property) === 1) {
                        $used[$i] = $matched = true;
                    }
                }
                if (! $matched) {
                    $failures[] = $uid.' | '.$property;
                }
            }
        }
        self::assertGreaterThan(0, $cards);
        self::assertSame([], $failures, 'Properties that did not come back (fix the converter, or add a reasoned roundTripLoss entry).');
        $stale = [];
        foreach ($entries as $i => $entry) {
            if (! $used[$i]) {
                $stale[] = $entry['uid'].' | '.$entry['property'];
            }
        }
        self::assertSame([], $stale, 'Stale roundTripLoss entries: the loss they list no longer happens, remove them.');
    }
}
