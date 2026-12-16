export type AccessSettings = Required<import('../../../protocol/src/types.js').AccessSettings>;

export function getAccessSettingsSnapshot(state: {
  accessSettings?: import('../../../protocol/src/types.js').AccessSettings;
  accessSettingsRevision?: string;
}) {
  return {
    settings: { ...DEFAULT_ACCESS_SETTINGS, ...state.accessSettings },
    settingsRevision: state.accessSettingsRevision ?? 'unknown',
  } satisfies import('../../../protocol/src/types.js').AccessSettingsSnapshot;
}

export function getAccessPolicyDenial(
  state: Parameters<typeof getAccessSettingsSnapshot>[0],
  setting: keyof AccessSettings
): Record<string, unknown> {
  return {
    reason: 'policy_setting_disabled',
    setting,
    dispatched: false,
    ...getAccessSettingsSnapshot(state),
  };
}

export function isNavigationAllowed(
  currentUrl: string,
  destinationUrl: string,
  allowOffDomainNavigation: boolean
): boolean {
  const current = new URL(currentUrl);
  const destination = new URL(destinationUrl);
  // A blank tab has no hostname yet. Ports and schemes do not change domains.
  return allowOffDomainNavigation || !current.hostname || current.hostname === destination.hostname;
}

export const DEFAULT_ACCESS_SETTINGS: Readonly<AccessSettings> = Object.freeze({
  allowCreatingTabs: true,
  maxAiTabs: 10,
  allowClosingUserTabs: false,
  allowSwitchingActiveTabs: true,
  closeAiTabsWhenDone: true,
  allowOffDomainNavigation: false,
  allowResponseBodyReads: false,
  allowIndexedDBReads: false,
});

export function isValidTabLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function normalizeAccessSettings(value: unknown): AccessSettings {
  const candidate = value && typeof value === 'object' ? value : {};
  const result = { ...DEFAULT_ACCESS_SETTINGS };
  for (const key of Object.keys(result) as Array<keyof AccessSettings>) {
    const setting: unknown = Reflect.get(candidate, key);
    if (key === 'maxAiTabs') {
      if (isValidTabLimit(setting)) result[key] = setting;
    } else if (typeof setting === 'boolean') result[key] = setting;
  }
  return result;
}

export function sensitiveReadSetting(
  source: import('../../../protocol/src/types.js').SensitiveGatedSource
) {
  return ({ response_body: 'allowResponseBodyReads', indexeddb: 'allowIndexedDBReads' } as const)[
    source
  ];
}
