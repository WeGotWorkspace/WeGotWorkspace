<?php

declare(strict_types=1);

namespace App\Services\Mail\Mime;

/** Address header values to JMAP EmailAddress lists (`[{name, email}]`). */
final class MailAddressList
{
    private const MAX_ADDRESSES = 200;

    /** @return list<array{name: ?string, email: string}> */
    public static function parse(?string $value): array
    {
        if ($value === null || trim($value) === '') {
            return [];
        }
        $addresses = [];
        foreach (self::splitTopLevel($value) as $item) {
            // A group `Name: a, b;` keeps its members.
            if (preg_match('/^[^"<]*?:(.*);?$/s', $item, $group) === 1 && ! str_contains(explode(':', $item, 2)[0], '@')) {
                foreach (self::splitTopLevel(rtrim($group[1], "; \t")) as $member) {
                    $address = self::one($member);
                    if ($address !== null) {
                        $addresses[] = $address;
                    }
                }

                continue;
            }
            $address = self::one($item);
            if ($address !== null) {
                $addresses[] = $address;
            }
            if (count($addresses) >= self::MAX_ADDRESSES) {
                break;
            }
        }

        return $addresses;
    }

    /** @return array{name: ?string, email: string}|null */
    private static function one(string $item): ?array
    {
        $item = trim($item);
        if ($item === '') {
            return null;
        }
        if (preg_match('/^(.*)<([^<>]*)>\s*$/s', $item, $m) === 1) {
            $name = trim($m[1]);
            if (str_starts_with($name, '"') && str_ends_with($name, '"') && strlen($name) >= 2) {
                $name = stripcslashes(substr($name, 1, -1));
            }
            $name = trim(MimeHeaderValue::decodeWords($name));
            $email = trim($m[2]);

            return $email === '' ? null : ['name' => $name !== '' ? $name : null, 'email' => $email];
        }
        // `a@b (Name)` comment form.
        if (preg_match('/^(\S+@\S+)\s*\((.*)\)$/', $item, $m) === 1) {
            return ['name' => trim(MimeHeaderValue::decodeWords($m[2])) ?: null, 'email' => $m[1]];
        }

        return ['name' => null, 'email' => $item];
    }

    /** @return list<string> */
    private static function splitTopLevel(string $value): array
    {
        $items = [];
        $current = '';
        $quoted = false;
        $angle = 0;
        $length = strlen($value);
        for ($i = 0; $i < $length; $i++) {
            $char = $value[$i];
            if ($char === '\\' && $quoted && $i + 1 < $length) {
                $current .= $char.$value[++$i];

                continue;
            }
            if ($char === '"') {
                $quoted = ! $quoted;
            } elseif (! $quoted && $char === '<') {
                $angle++;
            } elseif (! $quoted && $char === '>') {
                $angle = max(0, $angle - 1);
            } elseif (! $quoted && $angle === 0 && $char === ',') {
                $items[] = $current;
                $current = '';

                continue;
            }
            $current .= $char;
        }
        $items[] = $current;

        return array_values(array_filter(array_map('trim', $items), static fn (string $s): bool => $s !== ''));
    }
}
