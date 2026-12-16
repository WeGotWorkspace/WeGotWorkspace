@extends('consent.layout')

@section('title', 'Authorize '.$app)

@section('content')
    <header class="consent-header-block">
        <h1 class="consent-title">Authorize {{ $app }}?</h1>
        <p class="consent-lead">This app wants access to your files.</p>
    </header>
    <form method="post" action="{{ \App\Services\Native\NativeClient::AUTHORIZE_PATH }}">
        <input type="hidden" name="request" value="{{ $sealed }}">
        <dl class="consent-rows">
            <div class="consent-row"><dt>Device</dt><dd>{{ $label }}</dd></div>
            <div class="consent-row"><dt>Workspace</dt><dd>{{ $workspace }}</dd></div>
            <div class="consent-row"><dt>Account</dt><dd>{{ $username }}</dd></div>
        </dl>
        @include('consent.partials.notice', [
            'title' => 'Did you start this yourself?',
            'message' => 'Authorize it only if you just started this in the app on your own device. The device then reads and changes your files until you sign it out.',
        ])
        <div class="consent-actions">
            <button type="submit" name="decision" value="deny" class="consent-btn consent-btn--outline">Deny</button>
            <button type="submit" name="decision" value="allow" class="consent-btn consent-btn--primary">Authorize</button>
        </div>
    </form>
@endsection

@section('below')
    <p class="consent-aside"><a class="consent-link" href="{{ $otherAccount }}">Use another account</a></p>
@endsection
