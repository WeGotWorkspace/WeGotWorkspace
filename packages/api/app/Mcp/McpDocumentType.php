<?php

declare(strict_types=1);

namespace App\Mcp;

/**
 * A suite file type that MCP reads and writes as whole text on Drive: a Doc (`.md`) or a
 * spreadsheet (`.ycsv`, CSV with YAML frontmatter, docs/architecture/ycsv-spec.md).
 */
final readonly class McpDocumentType
{
    private function __construct(
        public string $extension,
        public string $noun,
        public string $pathDescription,
        public string $textDescription,
        private string $pathError,
    ) {}

    public static function doc(): self
    {
        return new self('md', 'Doc', 'Docs file path (must end in .md)', 'Markdown text (create and update)', 'path must be a Markdown (.md) Docs file.');
    }

    public static function spreadsheet(): self
    {
        return new self('ycsv', 'spreadsheet', 'Sheets file path (must end in .ycsv)', 'Whole YCSV text (create and update)', 'path must be a spreadsheet (.ycsv) Sheets file.');
    }

    public function matches(string $path): bool
    {
        return str_ends_with(strtolower($path), '.'.$this->extension);
    }

    public function assertPath(string $path): void
    {
        if (! $this->matches($path)) {
            throw new \InvalidArgumentException($this->pathError);
        }
    }
}
