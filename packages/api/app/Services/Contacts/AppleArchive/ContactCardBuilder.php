<?php

declare(strict_types=1);

namespace App\Services\Contacts\AppleArchive;

use App\Services\AppleArchive\AppleEpoch;

/**
 * One Contacts row (plus its child rows) -> the logical lines of a vCard 3.0.
 * Every value goes through VCardTextWriter. The photo is not part of the lines:
 * the mapper decides whether it fits.
 */
final class ContactCardBuilder
{
    /** Apple label => vCard TYPE. Labels not listed here keep their text in an X-ABLabel. */
    private const TYPES = [
        'Home' => 'HOME', 'Work' => 'WORK', 'Other' => 'OTHER', 'Mobile' => 'CELL', 'iPhone' => 'CELL,IPHONE',
        'WorkFAX' => 'WORK,FAX', 'HomeFAX' => 'HOME,FAX', 'Pager' => 'PAGER', 'Fax' => 'FAX',
    ];

    /** Apple year 1604 means "no year". */
    private const NO_YEAR = 1604;

    /** @var list<string> */
    private array $lines = [];

    private int $items = 0;

    /** @var array<string, int> */
    private array $unconverted = [];

    private bool $hasContent = false;

    /**
     * @param  array<string, mixed>  $row
     * @param  array<string, list<array<string, mixed>>>  $kids  child rows by table name
     */
    public function __construct(private readonly array $row, private readonly array $kids, private readonly string $uid) {}

    /** @return array{lines: list<string>, name: string, empty: bool, unconverted: array<string, int>} */
    public function build(): array
    {
        $this->lines = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:'.VCardTextWriter::lite($this->uid)];
        $name = $this->names();
        $this->organization();
        $this->birthday();
        $this->emailsPhonesUrls();
        $this->addresses();
        $this->relatedNames();
        $this->social();
        $this->messaging();
        $this->dates();
        $this->note();
        $this->revision();
        $this->unconvertedCounts();

        return ['lines' => $this->lines, 'name' => $name, 'empty' => ! $this->hasContent, 'unconverted' => $this->unconverted];
    }

    private function str(string $column): ?string
    {
        $value = $this->row[$column] ?? null;
        if (! is_string($value)) {
            return null;
        }
        $value = VCardTextWriter::clean($value);

        return trim($value) === '' ? null : $value;
    }

    private function add(string $line): void
    {
        $this->lines[] = $line;
        $this->hasContent = true;
    }

    private function names(): string
    {
        $first = $this->str('ZFIRSTNAME');
        $middle = $this->str('ZMIDDLENAME');
        $last = $this->str('ZLASTNAME');
        $org = $this->str('ZORGANIZATION');
        $nick = $this->str('ZNICKNAME');
        $n = implode(';', [VCardTextWriter::text($last), VCardTextWriter::text($first), VCardTextWriter::text($middle), VCardTextWriter::text($this->str('ZTITLE')), VCardTextWriter::text($this->str('ZSUFFIX'))]);
        $display = trim(implode(' ', array_filter([$first, $middle, $last], static fn (?string $p): bool => $p !== null)));
        if ($display === '') {
            $display = $org ?? $nick ?? $this->firstValue('ZABCDEMAILADDRESS', 'ZADDRESS') ?? $this->firstValue('ZABCDPHONENUMBER', 'ZFULLNUMBER') ?? '';
        }
        if ($first !== null || $middle !== null || $last !== null || $this->str('ZTITLE') !== null || $this->str('ZSUFFIX') !== null) {
            $this->hasContent = true;
        }
        $this->lines[] = 'N:'.$n;
        $this->lines[] = 'FN:'.VCardTextWriter::text($display);
        if ($nick !== null) {
            $this->add('NICKNAME:'.VCardTextWriter::text($nick));
        }
        foreach (['ZMAIDENNAME' => 'X-MAIDENNAME', 'ZPHONETICFIRSTNAME' => 'X-PHONETIC-FIRST-NAME', 'ZPHONETICMIDDLENAME' => 'X-PHONETIC-MIDDLE-NAME', 'ZPHONETICLASTNAME' => 'X-PHONETIC-LAST-NAME', 'ZPHONETICORGANIZATION' => 'X-PHONETIC-ORG'] as $column => $property) {
            if (($value = $this->str($column)) !== null) {
                $this->add($property.':'.VCardTextWriter::text($value));
            }
        }

        return $display;
    }

    private function firstValue(string $table, string $column): ?string
    {
        foreach ($this->kids[$table] ?? [] as $child) {
            $value = $child[$column] ?? null;
            if (is_string($value) && trim($value) !== '') {
                return VCardTextWriter::clean($value);
            }
        }

        return null;
    }

    private function organization(): void
    {
        $org = $this->str('ZORGANIZATION');
        $dept = $this->str('ZDEPARTMENT');
        if ($org !== null || $dept !== null) {
            $this->add('ORG:'.VCardTextWriter::text($org).($dept !== null ? ';'.VCardTextWriter::text($dept) : ''));
        }
        if (($title = $this->str('ZJOBTITLE')) !== null) {
            $this->add('TITLE:'.VCardTextWriter::text($title));
        }
    }

    private function birthday(): void
    {
        $full = $this->row['ZBIRTHDAY'] ?? null;
        $yearless = $this->row['ZBIRTHDAYYEARLESS'] ?? null;
        $source = is_numeric($full) ? $full : (is_numeric($yearless) ? $yearless : null);
        if ($source === null) {
            return;
        }
        $this->add('BDAY:'.self::date((float) $source, is_numeric($full) ? false : true));
    }

    /** A date as YYYY-MM-DD, or --MMDD when Apple has no year (year 1604, or only the yearless value). */
    private static function date(float $seconds, bool $forceYearless): string
    {
        $parts = AppleEpoch::toDateParts($seconds);
        if ($forceYearless || $parts['year'] === self::NO_YEAR) {
            return sprintf('--%02d%02d', $parts['month'], $parts['day']);
        }

        return sprintf('%04d-%02d-%02d', $parts['year'], $parts['month'], $parts['day']);
    }

    /**
     * Type token(s) for a label, else the label text for an X-ABLabel.
     *
     * @return array{0: ?string, 1: ?string}
     */
    private static function label(mixed $raw): array
    {
        if (! is_string($raw) || trim($raw) === '') {
            return [null, null];
        }
        $label = preg_match('/^_\$!<(.+)>!\$_$/s', $raw, $m) === 1 ? $m[1] : $raw;
        if (isset(self::TYPES[$label])) {
            return [self::TYPES[$label], null];
        }

        return [null, VCardTextWriter::clean($label)];
    }

    /** Emits one labelled property; a custom label travels in itemN.X-ABLabel. */
    private function labelled(string $name, string $value, mixed $rawLabel, string $extraParams = ''): void
    {
        [$type, $custom] = self::label($rawLabel);
        $params = array_filter([$type !== null ? 'TYPE='.$type : '', $extraParams]);
        if ($custom !== null) {
            $group = 'item'.(++$this->items);
            $this->add(VCardTextWriter::line($name, $value, implode(';', $params), $group));
            $this->lines[] = VCardTextWriter::line('X-ABLabel', VCardTextWriter::text($custom), '', $group);

            return;
        }
        $this->add(VCardTextWriter::line($name, $value, implode(';', $params)));
    }

    private function emailsPhonesUrls(): void
    {
        foreach ($this->kids['ZABCDEMAILADDRESS'] ?? [] as $r) {
            if (is_string($r['ZADDRESS'] ?? null) && trim($r['ZADDRESS']) !== '') {
                $this->labelled('EMAIL', VCardTextWriter::lite($r['ZADDRESS']), $r['ZLABEL'] ?? null, 'TYPE=INTERNET');
            }
        }
        foreach ($this->kids['ZABCDPHONENUMBER'] ?? [] as $r) {
            if (is_string($r['ZFULLNUMBER'] ?? null) && trim($r['ZFULLNUMBER']) !== '') {
                $this->labelled('TEL', VCardTextWriter::lite($r['ZFULLNUMBER']), $r['ZLABEL'] ?? null);
            }
        }
        foreach ($this->kids['ZABCDURLADDRESS'] ?? [] as $r) {
            if (is_string($r['ZURL'] ?? null) && trim($r['ZURL']) !== '') {
                $this->labelled('URL', VCardTextWriter::lite($r['ZURL']), $r['ZLABEL'] ?? null);
            }
        }
    }

    private function addresses(): void
    {
        foreach ($this->kids['ZABCDPOSTALADDRESS'] ?? [] as $r) {
            $get = static fn (string $c): ?string => is_string($r[$c] ?? null) && trim($r[$c]) !== '' ? $r[$c] : null;
            $parts = [null, $get('ZSUBLOCALITY'), $get('ZSTREET'), $get('ZCITY'), $get('ZSTATE'), $get('ZZIPCODE'), $get('ZCOUNTRYNAME')];
            if (array_filter($parts, static fn (?string $p): bool => $p !== null) === []) {
                continue;
            }
            $value = implode(';', array_map(VCardTextWriter::text(...), $parts));
            [$type, $custom] = self::label($r['ZLABEL'] ?? null);
            $group = 'item'.(++$this->items);
            $this->add(VCardTextWriter::line('ADR', $value, $type !== null ? 'TYPE='.$type : '', $group));
            if ($custom !== null) {
                $this->lines[] = VCardTextWriter::line('X-ABLabel', VCardTextWriter::text($custom), '', $group);
            }
            if (($code = $get('ZCOUNTRYCODE')) !== null) {
                $this->lines[] = VCardTextWriter::line('X-ABADR', VCardTextWriter::text(strtolower($code)), '', $group);
            }
            if ($get('ZREGION') !== null && $get('ZREGION') !== $get('ZSTATE')) {
                $this->unconverted['address_region'] = ($this->unconverted['address_region'] ?? 0) + 1;
            }
        }
    }

    private function relatedNames(): void
    {
        foreach ($this->kids['ZABCDRELATEDNAME'] ?? [] as $r) {
            if (! is_string($r['ZNAME'] ?? null) || trim($r['ZNAME']) === '') {
                continue;
            }
            $group = 'item'.(++$this->items);
            $this->add(VCardTextWriter::line('X-ABRELATEDNAMES', VCardTextWriter::text($r['ZNAME']), '', $group));
            [$type, $custom] = self::label($r['ZLABEL'] ?? null);
            $label = $custom ?? ($type !== null ? ucfirst(strtolower(explode(',', $type)[0])) : null);
            if ($label !== null) {
                $this->lines[] = VCardTextWriter::line('X-ABLabel', VCardTextWriter::text($label), '', $group);
            }
        }
    }

    private function social(): void
    {
        foreach ($this->kids['ZABCDSOCIALPROFILE'] ?? [] as $r) {
            $value = $r['ZURLSTRING'] ?? null;
            if (! is_string($value) || trim($value) === '') {
                $value = $r['ZUSERNAME'] ?? ($r['ZUSERIDENTIFIER'] ?? null);
            }
            if (is_string($value) && trim($value) !== '') {
                $service = VCardTextWriter::token(is_string($r['ZSERVICENAME'] ?? null) ? $r['ZSERVICENAME'] : null);
                $this->add('X-SOCIALPROFILE;TYPE='.$service.':'.VCardTextWriter::lite($value));
            }
        }
    }

    private function messaging(): void
    {
        foreach ($this->kids['ZABCDMESSAGINGADDRESS'] ?? [] as $r) {
            $handle = $r['ZADDRESS'] ?? ($r['ZUSERIDENTIFIER'] ?? null);
            if (! is_string($handle) || trim($handle) === '') {
                continue;
            }
            $service = is_string($r['svc'] ?? null) && $r['svc'] !== '' ? $r['svc'] : (is_string($r['ZBUNDLEIDENTIFIERSSTRING'] ?? null) ? $r['ZBUNDLEIDENTIFIERSSTRING'] : 'other');
            $token = VCardTextWriter::token($service);
            $this->labelled('IMPP', VCardTextWriter::lite(strtolower($token).':'.trim($handle)), $r['ZLABEL'] ?? null, 'X-SERVICE-TYPE='.$token);
        }
    }

    private function dates(): void
    {
        foreach ($this->kids['ZABCDCONTACTDATE'] ?? [] as $r) {
            $seconds = $r['ZDATE'] ?? ($r['ZDATEYEARLESS'] ?? null);
            if (! is_numeric($seconds)) {
                continue;
            }
            $group = 'item'.(++$this->items);
            $yearless = ! is_numeric($r['ZDATE'] ?? null);
            $this->add(VCardTextWriter::line('X-ABDATE', self::date((float) $seconds, $yearless), '', $group));
            [$type, $custom] = self::label($r['ZLABEL'] ?? null);
            $label = $custom ?? ($type !== null ? ucfirst(strtolower($type)) : 'Other');
            $this->lines[] = VCardTextWriter::line('X-ABLabel', VCardTextWriter::text($label), '', $group);
        }
    }

    private function note(): void
    {
        foreach ($this->kids['ZABCDNOTE'] ?? [] as $r) {
            if (is_string($r['ZTEXT'] ?? null) && trim($r['ZTEXT']) !== '') {
                $this->add('NOTE:'.VCardTextWriter::text($r['ZTEXT']));

                return;
            }
        }
    }

    private function revision(): void
    {
        $modified = $this->row['ZMODIFICATIONDATE'] ?? null;
        if (is_numeric($modified)) {
            $this->lines[] = 'REV:'.gmdate('Ymd\THis\Z', AppleEpoch::toUnix((float) $modified));
        }
    }

    private function unconvertedCounts(): void
    {
        $flags = ['ZMEMOJIMETADATA' => 'memoji', 'ZPHONEMEDATA' => 'phone_me_data', 'ZLUNARBIRTHDAYCOMPONENTS' => 'lunar_birthday'];
        foreach ($flags as $column => $key) {
            if (($this->row[$column] ?? null) !== null) {
                $this->unconverted[$key] = 1;
            }
        }
        foreach (['ZABCDCUSTOMPROPERTY' => 'custom_property', 'ZABCDUNKNOWNPROPERTY' => 'unknown_property', 'ZABCDCALENDARURI' => 'calendar_uri', 'ZABCDDATECOMPONENTS' => 'date_components'] as $table => $key) {
            if (($this->kids[$table] ?? []) !== []) {
                $this->unconverted[$key] = ($this->unconverted[$key] ?? 0) + count($this->kids[$table]);
            }
        }
    }
}
