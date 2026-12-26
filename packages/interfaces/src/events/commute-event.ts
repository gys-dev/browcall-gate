export enum CommuteEvent {
    Register = 'register',
    RegisterResponse = 'register_response',

    Chat = 'chat',
    ChatResponse = 'chat_response',
    ChatStreamStart = 'chat_stream_start',
    ChatStreamChunk = 'chat_stream_chunk',
    ChatStreamEnd = 'chat_stream_end',
    CancelChat = 'cancel_chat',

    DomInspect = 'dom_inspect',
    DomInspectResponse = 'dom_inspect_response',
    SelectorUpdate = 'selector_update',
    SelectorUpdateResponse = 'selector_update_response',

    ContextCompactRequest = 'context_compact_request',
    ContextCompactResponse = 'context_compact_response',
    ContextReset = 'context_reset',
    ContextResetResponse = 'context_reset_response',
    TabSwitchPrepare = 'tab_switch_prepare',
    TabSwitchPrepareResponse = 'tab_switch_prepare_response',

    SelectorHealthCheck = 'selector_health_check',
    SelectorHealthCheckResponse = 'selector_health_check_response',
    WorkspaceBind = 'workspace_bind',
    WorkspaceBindResponse = 'workspace_bind_response',
}
