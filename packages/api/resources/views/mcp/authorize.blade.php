@extends('consent.layout')

@section('title', 'Connect assistant')
@section('columnClass', 'consent-column--wide')

@section('content')
    @php
        $host = \App\Services\Mcp\McpRedirectUris::displayHost($clientOrigin);
        $avatarParts = preg_split('/\s+/u', trim((string) $username), -1, PREG_SPLIT_NO_EMPTY);
        $avatarLetters = [];
        foreach (is_array($avatarParts) ? $avatarParts : [] as $part) {
            $avatarLetters[] = mb_strtoupper(mb_substr($part, 0, 1));
            if (count($avatarLetters) === 2) {
                break;
            }
        }
        $avatarInitials = $avatarLetters === [] ? '?' : implode('', $avatarLetters);
        $levelLabels = ['none' => 'None', 'read' => 'Read', 'write' => 'Read & write', 'share' => 'Read & write + share'];
        // Each app: the scope ids per access kind. Legacy aliases carry read and write in one id.
        $kindOf = static fn (string $id): string => str_ends_with($id, '.share')
            ? 'share'
            : ((str_ends_with($id, '.read') || $id === 'settings') ? 'read' : 'write');
        $optIn = \App\Services\Mcp\McpScopes::consentUncheckedByDefault();
        $apps = [];
        foreach ($scopeGroups as $group) {
            $byKind = ['read' => [], 'write' => [], 'share' => []];
            foreach ($group['scopes'] as $scope) {
                $byKind[$kindOf($scope->id)][] = $scope->id;
            }
            $levels = ['none' => []];
            $granted = [];
            foreach (['read' => 'read', 'write' => 'write', 'share' => 'share'] as $kind => $level) {
                if ($byKind[$kind] !== []) {
                    $granted = array_merge($granted, $byKind[$kind]);
                    $levels[$level] = $granted;
                }
            }
            // The highest of Read & write / Read that holds no opt-in scope (drive.share, mail.send).
            $default = 'none';
            foreach (['write', 'read'] as $level) {
                if (isset($levels[$level]) && array_intersect($levels[$level], $optIn) === []) {
                    $default = $level;
                    break;
                }
            }
            $apps[] = ['label' => (string) $group['label'], 'levels' => $levels, 'default' => $default, 'ids' => $granted];
        }
    @endphp
    <div class="consent-topbar">
        <span class="consent-client">
            <span class="consent-client__mark" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg></span>
            {{ $host }}
        </span>
        <span class="consent-chip" role="img" aria-label="Signed in as {{ $username }}"><span class="consent-chip__avatar">{{ $avatarInitials }}</span>{{ $username }}</span>
    </div>
    <header class="consent-header-block">
        <h1 class="consent-title">Connect {{ $host }}</h1>
        <p class="consent-lead">This app wants access to your workspace. What you allow is sent to the assistant’s model; you can revoke it in Settings → AI assistants.</p>
    </header>
    <form method="post" action="{{ url('/oauth/authorize') }}">
        <input type="hidden" name="auth_token" value="{{ $authToken }}">
        <input type="hidden" name="intent" value="{{ $intent }}">
        <input type="hidden" name="client_id" value="{{ $client->id }}">
        <div class="consent-access" role="group" aria-labelledby="consent-access-title">
            <div class="consent-access__head">
                <span class="consent-access__title" id="consent-access-title">Access</span>
                <select class="consent-select" id="consent-set-all" aria-label="Set all" hidden>
                    <option value="" selected>Set all</option>
                    <option value="none">None</option>
                    <option value="read">Read</option>
                    <option value="write">Read &amp; write</option>
                </select>
            </div>
            @foreach ($apps as $app)
                @php
                    $iconId = \App\Services\Mcp\McpScopes::consentAppIcon($app['label']);
                    $selectId = 'consent-access-'.preg_replace('/[^A-Za-z0-9_-]/', '-', $app['label']);
                @endphp
                <div class="consent-access__row" data-consent-app>
                    <label class="consent-access__name" for="{{ $selectId }}">
                        @if ($iconId)
                            <img class="consent-app-icon" src="{{ url('/app-icons/'.$iconId.'.svg') }}" alt="" width="24" height="24">
                        @endif
                        {{ $app['label'] }}
                    </label>
                    {{-- The scope fields are what the form posts; the dropdown only flips them (so the page works with no script too). --}}
                    @foreach ($app['ids'] as $scopeId)
                        <input type="checkbox" class="consent-access__scope" name="scope[]" value="{{ $scopeId }}" @checked(in_array($scopeId, $app['levels'][$app['default']], true)) tabindex="-1" aria-hidden="true">
                    @endforeach
                    <select class="consent-select" id="{{ $selectId }}" aria-label="{{ $app['label'] }} access" data-levels="{{ json_encode($app['levels'], JSON_THROW_ON_ERROR) }}" hidden>
                        @foreach (array_keys($app['levels']) as $level)
                            <option value="{{ $level }}" @selected($level === $app['default'])>{{ $levelLabels[$level] }}</option>
                        @endforeach
                    </select>
                    <span class="consent-access__static" data-consent-static>{{ $levelLabels[$app['default']] }}</span>
                </div>
            @endforeach
        </div>
        <div class="consent-actions">
            <button type="submit" form="consent-deny" class="consent-btn consent-btn--outline">Deny</button>
            <button type="submit" class="consent-btn consent-btn--primary">Allow</button>
        </div>
    </form>
    <form id="consent-deny" method="post" action="{{ url('/oauth/authorize') }}" hidden>
        @method('DELETE')
        <input type="hidden" name="auth_token" value="{{ $authToken }}">
        <input type="hidden" name="intent" value="{{ $intent }}">
        <input type="hidden" name="client_id" value="{{ $client->id }}">
    </form>
    <script nonce="{{ app(\App\Support\CspNonce::class)->value() }}">
        (function () {
            var rows = document.querySelectorAll('[data-consent-app]');
            var rank = ['none', 'read', 'write', 'share'];
            function apply(row, level) {
                var select = row.querySelector('select');
                var ids = JSON.parse(select.dataset.levels)[level] || [];
                select.value = level;
                row.querySelectorAll('input[name="scope[]"]').forEach(function (box) {
                    box.checked = ids.indexOf(box.value) !== -1;
                });
            }
            rows.forEach(function (row) {
                var select = row.querySelector('select');
                select.hidden = false;
                row.querySelector('[data-consent-static]').hidden = true;
                select.addEventListener('change', function () { apply(row, select.value); });
            });
            var all = document.getElementById('consent-set-all');
            all.hidden = false;
            all.addEventListener('change', function () {
                var wanted = rank.indexOf(all.value);
                rows.forEach(function (row) {
                    var offered = Object.keys(JSON.parse(row.querySelector('select').dataset.levels));
                    var best = 'none';
                    offered.forEach(function (level) { if (rank.indexOf(level) <= wanted) { best = level; } });
                    apply(row, best);
                });
                all.value = '';
            });
            // One decision per page: a second submit would reach Passport after it consumed the auth token.
            document.querySelectorAll('form[action$="/oauth/authorize"]').forEach(function (form) {
                form.addEventListener('submit', function (event) {
                    if (document.documentElement.dataset.consentDecided === '1') {
                        event.preventDefault();
                        return;
                    }
                    document.documentElement.dataset.consentDecided = '1';
                    document.querySelectorAll('.consent-actions button').forEach(function (button) {
                        button.setAttribute('aria-disabled', 'true');
                    });
                });
            });
        })();
    </script>
@endsection
