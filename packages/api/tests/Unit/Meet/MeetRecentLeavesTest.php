<?php

declare(strict_types=1);

namespace Tests\Unit\Meet;

use App\Services\Meet\MeetRecentLeaves;
use Tests\TestCase;

final class MeetRecentLeavesTest extends TestCase
{
    private const BROWSER = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    public function test_a_guest_record_is_keyed_on_the_browser_and_used_once(): void
    {
        $leaves = new MeetRecentLeaves(60);
        $leaves->remember('room', self::BROWSER, 'g:old-session');

        // After a reload the guest has a new session key.
        $this->assertFalse($leaves->takeReturning('room', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'g:new-session'));
        $this->assertFalse($leaves->takeReturning('other-room', self::BROWSER, 'g:new-session'));
        $this->assertTrue($leaves->takeReturning('room', self::BROWSER, 'g:new-session'));
        $this->assertFalse($leaves->takeReturning('room', self::BROWSER, 'g:new-session'));
    }

    public function test_a_team_member_record_is_keyed_on_the_browser_and_the_account(): void
    {
        $leaves = new MeetRecentLeaves(60);
        $leaves->remember('room', self::BROWSER, 'u:alice');

        $this->assertFalse($leaves->takeReturning('room', self::BROWSER, 'u:bob'));
        $this->assertFalse($leaves->takeReturning('room', self::BROWSER, 'g:someone'));
        $this->assertTrue($leaves->takeReturning('room', self::BROWSER, 'u:alice'));
    }

    public function test_nothing_is_remembered_without_a_browser_id(): void
    {
        $leaves = new MeetRecentLeaves(60);
        $leaves->remember('room', '', 'u:alice');

        $this->assertFalse($leaves->takeReturning('room', null, 'u:alice'));
        $this->assertFalse($leaves->takeReturning('room', '', 'u:alice'));
    }
}
