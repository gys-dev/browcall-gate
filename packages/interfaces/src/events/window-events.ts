export enum ConnectWindowEnum {
    SetPorts = "SET_PORTS",
    Disconnect = "DISCONNECT",
    Disconnected = "DISCONNECTED",
    NewSession = 'NEW_SESSION',

    GetSession = 'GET_SESSION',
    GetTabId = "GET_TAB_ID",
    PollingSession = 'POLLING_SESSION',

    Occupied = 'OCCUPIED',
    Available = 'AVAILABLE',

    StartSelectorPicker = 'START_SELECTOR_PICKER',
    StopSelectorPicker = 'STOP_SELECTOR_PICKER',
    TestSelectors = 'TEST_SELECTORS',
    HighlightSelector = 'HIGHLIGHT_SELECTOR',

    ContextStatus = 'CONTEXT_STATUS',
    TriggerContextRotate = 'TRIGGER_CONTEXT_ROTATE',
    TriggerManualSummary = 'TRIGGER_MANUAL_SUMMARY',
    SwitchToNewChatTab = 'SWITCH_TO_NEW_CHAT_TAB',
    GetPendingCompactReload = 'GET_PENDING_COMPACT_RELOAD',
    SetPendingCompactReload = 'SET_PENDING_COMPACT_RELOAD',
    ClearPendingCompactReload = 'CLEAR_PENDING_COMPACT_RELOAD',
    UpdateSessionWorkspace = 'UPDATE_SESSION_WORKSPACE',
}

export interface TabSession {
    tabId: number;
    apiPort: number;
    socketPort: number;
    workspaceId?: string;
    projectDir?: string;
}

export interface WorkspaceWorkingMemory {
    workspaceId: string;
    goal: string;
    plan?: string;
    filesTouched: string[];
    keyDecisions: string[];
    openErrors: string[];
    updatedAt: string;
}


