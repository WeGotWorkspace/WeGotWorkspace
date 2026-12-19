<?php

declare(strict_types=1);

use App\Database\Migrations\WgwMigration;
use Illuminate\Database\Schema\Blueprint;

/**
 * Peer rows gain the certificate fingerprint the browser joined with (#2546). Every connection of
 * that browser in the room uses one certificate, and a receiver is planned to check a forwarded
 * offer or answer against this value (no client does yet), so a peer that only passes signals on
 * cannot sit in the middle of the media.
 * Only the peer's own join writes it. Empty for older clients.
 */
return new class extends WgwMigration
{
    private const PEER_TABLES = ['meet_peers', 'collab_peers', 'principal_peers'];

    public function up(): void
    {
        foreach (self::PEER_TABLES as $table) {
            if ($this->wgwHasTable($table) && ! $this->wgwHasColumn($table, 'fp')) {
                $this->wgw()->table($table, function (Blueprint $blueprint): void {
                    // "sha-256 " plus 32 colon-separated hex bytes is 103 characters.
                    $blueprint->string('fp', 104)->default('');
                });
            }
        }
    }

    public function down(): void
    {
        foreach (self::PEER_TABLES as $table) {
            if ($this->wgwHasColumn($table, 'fp')) {
                $this->wgw()->table($table, function (Blueprint $blueprint): void {
                    $blueprint->dropColumn('fp');
                });
            }
        }
    }
};
