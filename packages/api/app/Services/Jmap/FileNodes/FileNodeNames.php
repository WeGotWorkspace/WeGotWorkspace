<?php

declare(strict_types=1);

namespace App\Services\Jmap\FileNodes;

/** File and folder names on FileNode/set: the allowed ones, and the next free one for onExists "rename". */
final class FileNodeNames
{
    /** `report.txt` with number 2 is `report (2).txt`. */
    public static function numbered(string $name, int $number): string
    {
        $dot = strrpos($name, '.');
        if ($dot !== false && $dot > 0) {
            return substr($name, 0, $dot).' ('.$number.')'.substr($name, $dot);
        }

        return $name.' ('.$number.')';
    }

    /** @throws FileNodeSetError */
    public static function valid(mixed $name): string
    {
        if (! is_string($name)) {
            throw new FileNodeSetError(['type' => 'invalidProperties', 'description' => 'name is required.', 'properties' => ['name']]);
        }
        $name = trim($name);
        if (
            $name === ''
            || $name === '.'
            || $name === '..'
            || str_contains($name, '/')
            || str_contains($name, '\\')
            || str_contains($name, "\0")
            || strlen($name) > 255
        ) {
            throw new FileNodeSetError(['type' => 'invalidProperties', 'description' => 'Invalid node name.', 'properties' => ['name']]);
        }

        return $name;
    }
}
