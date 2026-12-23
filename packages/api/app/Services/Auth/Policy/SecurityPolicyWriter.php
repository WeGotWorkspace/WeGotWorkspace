<?php

declare(strict_types=1);

namespace App\Services\Auth\Policy;

use App\Exceptions\ApiHttpException;
use App\Models\AppSetting;
use App\Models\SecurityPolicyChange;
use App\Services\Auth\AdminRoleResolver;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * The only writer of the security policy (#3049): the admin endpoint and the
 * CLI. Every changed value is stored with who and when.
 *
 * The start of a policy's grace period (`*_since`) is set when the policy
 * becomes stricter, kept when it relaxes to a value that is still on, and
 * cleared when it goes off. The admins' two-factor start is set only when the
 * policy leaves off, so `admins` → `everyone` keeps an admin deadline that
 * already passed.
 */
final class SecurityPolicyWriter
{
    public function __construct(private AdminRoleResolver $admins) {}

    /**
     * @param  array{twoFactor?: mixed, protocolSignIn?: mixed, graceDays?: mixed}  $values
     * @return list<string> the settings that changed
     */
    public function save(array $values, string $actor): array
    {
        $proposed = self::validated($values);
        $now = Carbon::now();

        $changed = DB::connection('wgw')->transaction(function () use ($proposed, $actor, $now): array {
            $current = new SecurityPolicy($this->admins);
            $before = [
                SecurityPolicy::TWO_FACTOR => $current->twoFactor(),
                SecurityPolicy::PROTOCOL => $current->protocol(),
                SecurityPolicy::GRACE_DAYS => (string) $current->graceDays(),
            ];
            $changed = [];
            foreach ($proposed as $setting => $value) {
                if ($before[$setting] === (string) $value) {
                    continue;
                }
                AppSetting::setValue($setting, $setting === SecurityPolicy::GRACE_DAYS ? (int) $value : $value);
                SecurityPolicyChange::query()->create([
                    'actor' => $actor,
                    'setting' => $setting,
                    'old_value' => $before[$setting],
                    'new_value' => (string) $value,
                    'created_at' => $now,
                ]);
                $changed[] = $setting;
            }
            $this->moveSince(SecurityPolicy::TWO_FACTOR, SecurityPolicy::TWO_FACTOR_SINCE, SecurityPolicy::TWO_FACTOR_VALUES, $before, $proposed, $now);
            $this->moveAdminsSince($before, $proposed, $now);
            $this->moveSince(SecurityPolicy::PROTOCOL, SecurityPolicy::PROTOCOL_SINCE, SecurityPolicy::PROTOCOL_VALUES, $before, $proposed, $now);

            return $changed;
        });
        // The request-scoped policy was read before the save: the rest of this request
        // (the admin response, the CLI summary) reads the new values.
        app()->forgetInstance(SecurityPolicy::class);

        foreach ($changed as $setting) {
            Log::info('security_policy_changed', [
                'actor' => $actor,
                'setting' => $setting,
                'value' => (string) $proposed[$setting],
            ]);
        }

        return $changed;
    }

    /**
     * @param  array{twoFactor?: mixed, protocolSignIn?: mixed, graceDays?: mixed}  $values
     * @return array<string, string|int>
     */
    public static function validated(array $values): array
    {
        $out = [];
        if (array_key_exists('twoFactor', $values)) {
            if (! in_array($values['twoFactor'], SecurityPolicy::TWO_FACTOR_VALUES, true)) {
                throw new ApiHttpException(422, 'twoFactor must be off, admins or everyone.', 'invalid_request');
            }
            $out[SecurityPolicy::TWO_FACTOR] = (string) $values['twoFactor'];
        }
        if (array_key_exists('protocolSignIn', $values)) {
            if (! in_array($values['protocolSignIn'], SecurityPolicy::PROTOCOL_VALUES, true)) {
                throw new ApiHttpException(422, 'protocolSignIn must be account_password_allowed, app_passwords_only or off.', 'invalid_request');
            }
            $out[SecurityPolicy::PROTOCOL] = (string) $values['protocolSignIn'];
        }
        if (array_key_exists('graceDays', $values)) {
            $days = $values['graceDays'];
            if (! is_int($days) && ! (is_string($days) && ctype_digit($days))) {
                throw new ApiHttpException(422, 'graceDays must be a whole number of days.', 'invalid_request');
            }
            if ((int) $days < 0 || (int) $days > SecurityPolicy::MAX_GRACE_DAYS) {
                throw new ApiHttpException(422, 'graceDays must be between 0 and '.SecurityPolicy::MAX_GRACE_DAYS.'.', 'invalid_request');
            }
            $out[SecurityPolicy::GRACE_DAYS] = (string) (int) $days;
        }

        return $out;
    }

    /**
     * @param  list<string>  $order  values from loosest to strictest; the first is off
     * @param  array<string, string>  $before
     * @param  array<string, string|int>  $proposed
     */
    private function moveSince(string $setting, string $sinceKey, array $order, array $before, array $proposed, Carbon $now): void
    {
        if (! array_key_exists($setting, $proposed)) {
            return;
        }
        $old = array_search($before[$setting], $order, true);
        $new = array_search((string) $proposed[$setting], $order, true);
        if ($new === 0) {
            AppSetting::query()->where('name', $sinceKey)->delete();

            return;
        }
        if ($new > $old) {
            AppSetting::setValue($sinceKey, $now->copy()->utc()->toIso8601String());
        }
    }

    /**
     * @param  array<string, string>  $before
     * @param  array<string, string|int>  $proposed
     */
    private function moveAdminsSince(array $before, array $proposed, Carbon $now): void
    {
        if (! array_key_exists(SecurityPolicy::TWO_FACTOR, $proposed)) {
            return;
        }
        if ($proposed[SecurityPolicy::TWO_FACTOR] === SecurityPolicy::TWO_FACTOR_OFF) {
            AppSetting::query()->where('name', SecurityPolicy::TWO_FACTOR_ADMINS_SINCE)->delete();

            return;
        }
        if ($before[SecurityPolicy::TWO_FACTOR] === SecurityPolicy::TWO_FACTOR_OFF) {
            AppSetting::setValue(SecurityPolicy::TWO_FACTOR_ADMINS_SINCE, $now->copy()->utc()->toIso8601String());
        }
    }
}
