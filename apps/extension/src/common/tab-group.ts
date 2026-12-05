import { log } from './utils';

type TabGroupColor = NonNullable<chrome.tabGroups.UpdateProperties['color']>;

const TAB_GROUP_COLORS: TabGroupColor[] = [
    'cyan',
    'blue',
    'green',
    'purple',
    'orange',
    'pink',
    'yellow',
    'red',
];

export function getApiPortGroupTitle(apiPort: number): string {
    return `Browcall :${apiPort}`;
}

export function getApiPortGroupColor(apiPort: number): TabGroupColor {
    if (apiPort === 8766) return 'cyan';
    const index = Math.abs(Math.trunc(apiPort)) % TAB_GROUP_COLORS.length;
    return TAB_GROUP_COLORS[index];
}

/**
 * Group a pinned tab under a Chrome tab group identified by its API port.
 * Reuses an existing group with the same title in the tab's window if present.
 */
export async function groupTabByApiPort(tabId: number, apiPort: number): Promise<number | null> {
    if (
        typeof chrome === 'undefined' ||
        !chrome.tabs?.get ||
        !chrome.tabs?.group ||
        !chrome.tabGroups?.query ||
        !chrome.tabGroups?.update
    ) {
        return null;
    }

    try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab || typeof tab.windowId !== 'number') {
            return null;
        }

        const title = getApiPortGroupTitle(apiPort);
        const existingGroups = await chrome.tabGroups.query({
            windowId: tab.windowId,
            title,
        });

        if (existingGroups.length > 0) {
            const existingGroupId = existingGroups[0].id;
            if (tab.groupId === existingGroupId) {
                return existingGroupId;
            }
            const groupedId = await chrome.tabs.group({
                groupId: existingGroupId,
                tabIds: [tabId],
            });
            return groupedId;
        }

        const newGroupId = await chrome.tabs.group({
            createProperties: { windowId: tab.windowId },
            tabIds: [tabId],
        });
        await chrome.tabGroups.update(newGroupId, {
            title,
            color: getApiPortGroupColor(apiPort),
        });
        return newGroupId;
    } catch (err) {
        log('Failed to group tab by apiPort:', tabId, apiPort, err);
        return null;
    }
}

/**
 * Remove a disconnected tab from its Chrome tab group if grouped.
 */
export async function ungroupTab(tabId: number): Promise<void> {
    if (typeof chrome === 'undefined' || !chrome.tabs?.get || !chrome.tabs?.ungroup) {
        return;
    }

    try {
        const tab = await chrome.tabs.get(tabId);
        const noneGroupId = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;
        if (tab && typeof tab.groupId === 'number' && tab.groupId !== noneGroupId) {
            await chrome.tabs.ungroup(tabId);
        }
    } catch (err) {
        log('Failed to ungroup tab:', tabId, err);
    }
}
