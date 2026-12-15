@extends('mcp.layout')

@section('title', 'Connect device')
@section('mainClass', 'mcp-shell')

@section('content')
    <header class="mcp-header">
        <h1 class="mcp-title">This device cannot be connected</h1>
        <p class="mcp-lead">{{ $message }}</p>
    </header>
@endsection
