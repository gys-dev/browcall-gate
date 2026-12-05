import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    getApiPortGroupColor,
    getApiPortGroupTitle,
    groupTabByApiPort,
    ungroupTab,
} from '../tab-group';

describe('tab-group', () => {
    const mockTabsGet = vi.fn();
    const mockTabsGroup = vi.fn();
    const mockTabsUngroup = vi.fn();
    const mockTabGroupsQuery = vi.fn();
    const mockTabGroupsUpdate = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        (globalThis as any).chrome = {
            tabs: {
                get: mockTabsGet,
                group: mockTabsGroup,
                ungroup: mockTabsUngroup,
            },
            tabGroups: {
                TAB_GROUP_ID_NONE: -1,
                query: mockTabGroupsQuery,
                update: mockTabGroupsUpdate,
            },
        };
    });

    it('creates and titles a new tab group when none exists for apiPort', async () => {
        mockTabsGet.mockResolvedValue({ id: 101, windowId: 7, groupId: -1 });
        mockTabGroupsQuery.mockResolvedValue([]);
        mockTabsGroup.mockResolvedValue(55);
        mockTabGroupsUpdate.mockResolvedValue({});

        const groupId = await groupTabByApiPort(101, 8766);

        expect(groupId).toBe(55);
        expect(mockTabGroupsQuery).toHaveBeenCalledWith({
            windowId: 7,
            title: getApiPortGroupTitle(8766),
        });
        expect(mockTabsGroup).toHaveBeenCalledWith({
            createProperties: { windowId: 7 },
            tabIds: [101],
        });
        expect(mockTabGroupsUpdate).toHaveBeenCalledWith(55, {
            title: 'Browcall :8766',
            color: getApiPortGroupColor(8766),
        });
    });

    it('reuses existing tab group in the same window for the same apiPort', async () => {
        mockTabsGet.mockResolvedValue({ id: 102, windowId: 7, groupId: -1 });
        mockTabGroupsQuery.mockResolvedValue([{ id: 55, title: 'Browcall :8766' }]);
        mockTabsGroup.mockResolvedValue(55);

        const groupId = await groupTabByApiPort(102, 8766);

        expect(groupId).toBe(55);
        expect(mockTabsGroup).toHaveBeenCalledWith({
            groupId: 55,
            tabIds: [102],
        });
        expect(mockTabGroupsUpdate).not.toHaveBeenCalled();
    });

    it('ungroups a grouped tab on disconnect', async () => {
        mockTabsGet.mockResolvedValue({ id: 101, windowId: 7, groupId: 55 });
        mockTabsUngroup.mockResolvedValue(undefined);

        await ungroupTab(101);

        expect(mockTabsUngroup).toHaveBeenCalledWith(101);
    });

    it('does not call ungroup if tab is not in a group', async () => {
        mockTabsGet.mockResolvedValue({ id: 101, windowId: 7, groupId: -1 });

        await ungroupTab(101);

        expect(mockTabsUngroup).not.toHaveBeenCalled();
    });
});
