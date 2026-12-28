@extends('consent.layout')

@section('title', 'Assistants disabled')

@section('content')
    <header class="consent-header-block">
        <h1 class="consent-title">AI assistants are turned off</h1>
    </header>
    <p class="consent-problem" role="alert">Your administrator has disabled MCP access on this instance. Ask them to turn on AI assistants in Admin if you need to connect Claude, ChatGPT, or Mistral.</p>
@endsection
