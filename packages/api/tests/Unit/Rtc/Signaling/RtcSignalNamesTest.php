<?php

declare(strict_types=1);

namespace Tests\Unit\Rtc\Signaling;

use App\Services\Rtc\Signaling\RtcSignalNames;
use PHPUnit\Framework\TestCase;

/**
 * #3144: the eight kebab-case signal names and their snake_case successors.
 * The server reads both and, until the removal release (#3146), speaks the
 * old one, which every client in the field understands.
 */
final class RtcSignalNamesTest extends TestCase
{
    public function test_every_old_name_has_a_snake_case_successor(): void
    {
        $this->assertSame([
            'ice-batch' => 'ice_batch',
            'meet-dc' => 'meet_dc',
            'relay-jit' => 'relay_jit',
            'since-ack' => 'since_ack',
            'yjs-http' => 'yjs_http',
            'relay-hint' => 'relay_hint',
            'yjs-sv' => 'yjs_sv',
            'udp-blocked' => 'udp_blocked',
        ], RtcSignalNames::RENAMED);
    }

    public function test_canonical_reads_both_names(): void
    {
        $this->assertSame('yjs_sv', RtcSignalNames::canonical('yjs-sv'));
        $this->assertSame('yjs_sv', RtcSignalNames::canonical('yjs_sv'));
        $this->assertSame('offer', RtcSignalNames::canonical('offer'));
    }

    public function test_the_server_speaks_the_old_name_during_the_window(): void
    {
        $this->assertSame('relay-hint', RtcSignalNames::wire('relay_hint'));
        $this->assertSame('relay-hint', RtcSignalNames::wire('relay-hint'));
        $this->assertSame('open', RtcSignalNames::wire('open'));
    }

    public function test_aliases_lists_the_canonical_name_first(): void
    {
        $this->assertSame(['ice_batch', 'ice-batch'], RtcSignalNames::aliases('ice-batch'));
        $this->assertSame(['bin'], RtcSignalNames::aliases('bin'));
    }
}
