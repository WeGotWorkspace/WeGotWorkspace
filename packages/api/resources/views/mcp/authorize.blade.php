@extends('consent.layout')

@section('title', 'Connect assistant')
@section('columnClass', 'consent-column--wide')

@section('content')
    @php
        $avatarName = trim((string) $username);
        $avatarParts = preg_split('/\s+/u', $avatarName, -1, PREG_SPLIT_NO_EMPTY);
        $avatarLetters = [];
        if (is_array($avatarParts)) {
            foreach ($avatarParts as $part) {
                $avatarLetters[] = mb_strtoupper(mb_substr($part, 0, 1));
                if (count($avatarLetters) === 2) {
                    break;
                }
            }
        }
        $avatarInitials = $avatarLetters === [] ? '?' : implode('', $avatarLetters);
    @endphp
    <header class="consent-header-block">
        <div class="consent-avatar" role="img" aria-label="Signed in as {{ $username }}">{{ $avatarInitials }}</div>
        <h1 class="consent-title">Connect assistant</h1>
        <p class="consent-lead">
            Allow <span class="consent-origin">{{ \App\Services\Mcp\McpRedirectUris::displayHost($clientOrigin) }}</span>
            to access your workspace?
        </p>
    </header>
    <form method="post" action="{{ url('/oauth/authorize') }}">
        <input type="hidden" name="auth_token" value="{{ $authToken }}">
        <input type="hidden" name="intent" value="{{ $intent }}">
        <input type="hidden" name="client_id" value="{{ $client->id }}">
        <div>
            <p class="consent-permissions-title" id="consent-permissions-heading">Permissions</p>
            <p class="consent-permissions-hint" id="consent-permissions-hint">
                Choose what this assistant may do.
            </p>
            <div class="consent-notice--spaced">
                @include('consent.partials.notice', [
                    'title' => 'Content you allow here leaves this instance',
                    'message' => 'Data is sent to the assistant vendor’s model. You can revoke access later in Settings → Connected assistants.',
                ])
            </div>
            <div class="consent-scope-groups" role="group" aria-labelledby="consent-permissions-heading" aria-describedby="consent-permissions-hint">
                @foreach ($scopeGroups as $group)
                    @php
                        $groupLabel = (string) $group['label'];
                        $iconId = \App\Services\Mcp\McpScopes::consentAppIcon($groupLabel);
                    @endphp
                    <section class="consent-scope-group">
                        <h2 class="consent-scope-group__heading">
                            @if ($iconId)
                                <img
                                    class="consent-app-icon"
                                    src="{{ url('/app-icons/'.$iconId.'.svg') }}"
                                    alt=""
                                    width="28"
                                    height="28"
                                >
                            @endif
                            {{ $groupLabel }}
                        </h2>
                        @foreach ($group['scopes'] as $scope)
                            @php
                                $scopeId = $scope->id;
                                $description = $scopeCatalog[$scopeId] ?? $scope->description;
                                $inputId = 'scope-'.preg_replace('/[^A-Za-z0-9_-]/', '-', $scopeId);
                                $descId = $inputId.'-desc';
                            @endphp
                            <div class="consent-scope">
                                <span class="consent-scope__desc" id="{{ $descId }}">{{ $description }}</span>
                                <span class="consent-switch">
                                    <input
                                        id="{{ $inputId }}"
                                        type="checkbox"
                                        role="switch"
                                        name="scope[]"
                                        value="{{ $scopeId }}"
                                        @checked(! in_array($scopeId, \App\Services\Mcp\McpScopes::consentUncheckedByDefault(), true))
                                        aria-labelledby="{{ $descId }}"
                                    >
                                    <span class="consent-switch__track" aria-hidden="true"></span>
                                </span>
                            </div>
                        @endforeach
                    </section>
                @endforeach
            </div>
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
    {{-- One decision per page: a second submit would reach Passport after it consumed the auth token. --}}
    <script nonce="{{ app(\App\Support\CspNonce::class)->value() }}">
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
    </script>
@endsection
