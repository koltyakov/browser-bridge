import {
  createFailure,
  createSuccess,
  ERROR_CODES,
  normalizeTabCreateParams,
  normalizeTabListParams,
  paginateTabList,
} from '../../../protocol/src/index.js';
import { safeOrigin, summarizeTabResult } from './background-helpers.js';
import { isGrantedTab } from './background-access.js';
import { getAccessPolicyDenial } from './access-settings.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type BridgeResponse = import('../../../protocol/src/types.js').BridgeResponse;

export type BackgroundTabState = {
  enabledWindow: { windowId: number; enabledAt?: number; tabId?: number } | null;
  aiCreatedTabs?: Record<string, { windowId: number; enabledAt: number }>;
  accessSettings?: import('./access-settings.js').AccessSettings;
  accessSettingsRevision?: string;
  workingTabId?: number | null;
};

export type TabHandlerDependencies = {
  queryTabs: (query: { windowId: number }) => Promise<chrome.tabs.Tab[]>;
  createTab: (properties: {
    url: string;
    active: boolean;
    windowId: number;
  }) => Promise<chrome.tabs.Tab>;
};

export async function handleListTabs(
  request: BridgeRequest,
  state: BackgroundTabState,
  dependencies: Pick<TabHandlerDependencies, 'queryTabs'>,
  accessDeniedWindowOffMessage: string
): Promise<BridgeResponse> {
  if (!state.enabledWindow) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      accessDeniedWindowOffMessage,
      null,
      {
        method: request.method,
      }
    );
  }

  const params = request.params ?? {};
  const { query, limit, offset } = normalizeTabListParams(params);
  const tabs = await dependencies.queryTabs({
    windowId: state.enabledWindow.windowId,
  });
  const summarized = tabs
    .filter((tab) => tab.id !== undefined && isGrantedTab(state, tab.id, tab.windowId))
    .map((tab) => {
      if (typeof tab.id !== 'number' || !Number.isFinite(tab.id) || typeof tab.url !== 'string') {
        return null;
      }
      const title = tab.title ?? '';
      if (query && !title.toLowerCase().includes(query) && !tab.url.toLowerCase().includes(query)) {
        return null;
      }
      return {
        tabId: tab.id,
        windowId: tab.windowId,
        active: Boolean(tab.active),
        title,
        origin: safeOrigin(tab.url),
        url: tab.url,
        ...(tab.id === state.workingTabId ? { working: true } : {}),
      };
    })
    .filter((tab) => tab !== null);
  const listing =
    limit === null ? { tabs: summarized } : paginateTabList(summarized, { limit, offset });
  return createSuccess(request.id, query ? { ...listing, filtered: true } : listing, {
    method: request.method,
  });
}

export async function handleCreateTab(
  request: BridgeRequest,
  state: BackgroundTabState,
  dependencies: Pick<TabHandlerDependencies, 'createTab'>,
  accessDeniedWindowOffMessage: string
): Promise<BridgeResponse> {
  if (!state.enabledWindow) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      accessDeniedWindowOffMessage,
      null,
      {
        method: request.method,
      }
    );
  }
  if (state.accessSettings?.allowCreatingTabs === false) {
    return createFailure(
      request.id,
      ERROR_CODES.ACCESS_DENIED,
      'Creating new tabs is disabled in access settings.',
      getAccessPolicyDenial(state, 'allowCreatingTabs'),
      { method: request.method }
    );
  }
  const params = normalizeTabCreateParams(request.params);
  const tab = await dependencies.createTab({
    url: params.url,
    active: params.active,
    windowId: state.enabledWindow.windowId,
  });
  return createSuccess(request.id, summarizeTabResult(tab, request.method), {
    method: request.method,
  });
}
