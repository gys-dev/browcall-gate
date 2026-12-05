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
}

export interface TabSession {
    tabId: number;
    apiPort: number;
    socketPort: number;
}


