/** Canonical protocol types. Generate Go types and JSON Schema with make generate-protocol. */
export type BridgeRequestSource = 'cli' | 'mcp';
export type McpProtocolEra = 'legacy' | 'modern';

export type BridgeCallerSource = 'mcp' | 'environment' | 'explicit';

/** Best-effort display attribution only. Never use caller metadata for authorization. */
export interface BridgeCaller {
  name: string;
  version?: string;
  source: BridgeCallerSource;
  /** Environment variable name only, never its value. */
  signal?: string;
}

/** Registration on the JSON-lines transport; Chrome frames use the same JSON payloads. */
export interface BridgeRegistration {
  type: 'register';
  role: 'agent' | 'extension';
  authToken?: string;
  clientId?: string;
  browserName?: string;
  profileLabel?: string;
  browserExtensionId?: string;
  windowAccessUpdates?: boolean;
  windowActions?: boolean;
  mutationScheduling?: boolean;
  tokenEstimates?: boolean;
}

/** Control envelope accepted by the daemon. Per-operation validation checks required fields. */
export interface DaemonMessage {
  [key: string]: unknown;
  type?: string;
  role?: string;
  clientId?: string;
  requestId?: string;
  entry?: Record<string, unknown>;
  request?: BridgeRequest;
  status?: SetupStatus;
  error?: { message?: string } | string;
  response?: BridgeResponse;
  browserName?: string;
  profileLabel?: string;
  browserExtensionId?: string;
  accessEnabled?: boolean;
  accessSettings?: AccessSettingsSnapshot;
  enabledWindow?: unknown;
  windowAccessUpdates?: boolean;
  windowActions?: boolean;
  mutationScheduling?: boolean;
  tokenEstimates?: boolean;
  /** One-use receipt on an agent response, returned as requestId in agent.estimate. */
  estimateId?: string;
  estimatedTextTokens?: number;
  estimatedImageTokens?: number;
  action?: unknown;
  windowId?: unknown;
  enabledAt?: unknown;
  extensionId?: unknown;
  ok?: unknown;
  authToken?: string;
  at?: number;
  artifactId?: string;
  tabId?: number;
  artifact?: Record<string, unknown>;
  chunkIndex?: number;
  data?: string;
  journalId?: string;
  offset?: number;
  messageId?: string;
}

export interface TabPagination {
  totalCount: number;
  returnedCount: number;
  offset: number;
  omittedCount: number;
  truncated: boolean;
  nextOffset: number | null;
}

export interface ScrollContainerInfo {
  elementRef: string;
  tag: string;
  x: number;
  y: number;
  maxX: number;
  maxY: number;
  clientWidth: number;
  clientHeight: number;
}

export interface ScrollContainerDetection {
  container?: ScrollContainerInfo;
  ambiguous?: boolean;
  candidates?: ScrollContainerInfo[];
  truncated?: boolean;
}

export type AccessIntent = 'inspect' | 'interact' | 'capture' | 'navigate' | 'debugger' | 'general';

export interface AccessRequestParams {
  intent?: AccessIntent;
}

/** User-controlled extension policy. These settings do not grant window/tab access. */
export interface AccessSettings {
  allowCreatingTabs: boolean;
  /** Maximum open BBX-created tabs per window. Defaults to 10. Older extensions omit it. */
  maxAiTabs?: number;
  allowClosingUserTabs: boolean;
  /** Bring user tabs to the foreground. Agent-created tabs can always be activated. */
  allowSwitchingActiveTabs: boolean;
  closeAiTabsWhenDone: boolean;
  allowOffDomainNavigation: boolean;
  /** Independent opt-ins for captured response bodies and IndexedDB record values. */
  allowResponseBodyReads: boolean;
  allowIndexedDBReads: boolean;
}

export interface AccessSettingsSnapshot {
  settingsRevision: string;
  settings: AccessSettings;
}

export interface AccessWaitForChangeParams {
  /** Opaque settings revision from health.ping or a policy-denial response. */
  revision: string;
  /** Bounded read-only wait, 0..25000ms; default 25000. Never replays a blocked action. */
  timeoutMs?: number;
}

export interface NormalizedAccessWaitForChangeParams extends BridgeParams {
  revision: string;
  timeoutMs: number;
}

export interface AccessWaitForChangeResult extends AccessSettingsSnapshot {
  changed: boolean;
}

export interface NormalizedAccessRequestParams extends BridgeParams {
  intent: AccessIntent;
}

export type Capability =
  | 'page.read'
  | 'page.evaluate'
  | 'dom.read'
  | 'styles.read'
  | 'layout.read'
  | 'viewport.control'
  | 'navigation.control'
  | 'screenshot.partial'
  | 'patch.dom'
  | 'patch.styles'
  | 'cdp.dom_snapshot'
  | 'cdp.box_model'
  | 'cdp.styles'
  | 'cdp.input'
  | 'automation.input'
  | 'tabs.manage'
  | 'performance.read'
  | 'network.read'
  | 'network.intercept'
  | 'sensitive.read';

export type ErrorCode =
  | 'OUTCOME_NOT_MET'
  | 'WEBMCP_UNAVAILABLE'
  | 'WEBMCP_TOOL_STALE'
  | 'WEBMCP_BUSY'
  | 'WEBMCP_APPROVAL_DENIED'
  | 'WEBMCP_EXECUTION_UNCERTAIN'
  | 'ACCESS_DENIED'
  | 'TAB_MISMATCH'
  | 'ELEMENT_STALE'
  | 'ELEMENT_AMBIGUOUS'
  | 'ELEMENT_NOT_ACTIONABLE'
  | 'ELEMENT_OBSCURED'
  | 'ELEMENT_NOT_FOUND'
  | 'INPUT_UNSUPPORTED'
  | 'INPUT_INVALID_TARGET'
  | 'INPUT_FOCUS_CHANGED'
  | 'INPUT_VALUE_REJECTED'
  | 'DIALOG_BLOCKED'
  | 'DIALOG_NOT_OPEN'
  | 'DIALOG_ACTION_CONFLICT'
  | 'RESULT_TRUNCATED'
  | 'RESULT_TOO_LARGE'
  | 'SENSITIVE_TARGET_NOT_FOUND'
  | 'CONTENT_SCRIPT_UNAVAILABLE'
  | 'ARTIFACT_NOT_FOUND'
  | 'ARTIFACT_QUOTA_EXCEEDED'
  | 'ARTIFACT_TRANSFER_INVALID'
  | 'DOM_BASELINE_NOT_FOUND'
  | 'DOM_BASELINE_INVALIDATED'
  | 'DOM_BASELINE_QUOTA_EXCEEDED'
  | 'VISUAL_BASELINE_NOT_FOUND'
  | 'VISUAL_BASELINE_INVALIDATED'
  | 'VISUAL_BASELINE_QUOTA_EXCEEDED'
  | 'INTERNAL_ERROR'
  | 'INVALID_REQUEST'
  | 'NATIVE_HOST_UNAVAILABLE'
  | 'EXTENSION_DISCONNECTED'
  | 'TIMEOUT'
  | 'EVALUATION_FAILED'
  | 'REQUEST_CANCELED'
  | 'BRIDGE_BUSY'
  | 'DAEMON_UNAVAILABLE';

export type BridgeMethod =
  | 'session.start'
  | 'session.journal_read'
  | 'session.journal_delete'
  | 'session.status'
  | 'session.read'
  | 'session.stop'
  | 'session.export'
  | 'session.release'
  | 'files.stage'
  | 'files.release'
  | 'input.set_files'
  | 'input.paste_image'
  | 'download.resource'
  | 'download.start'
  | 'download.status'
  | 'download.pause'
  | 'download.resume'
  | 'download.cancel'
  | 'download.release'
  | 'emulation.apply'
  | 'emulation.status'
  | 'emulation.reset'
  | 'webmcp.list_tools'
  | 'webmcp.get_tool'
  | 'webmcp.execute_tool'
  | 'access.request'
  | 'access.wait_for_change'
  | 'protocol.describe'
  | 'protocol.capabilities'
  | 'tabs.list'
  | 'tabs.create'
  | 'tabs.close'
  | 'tabs.activate'
  | 'skill.get_runtime_context'
  | 'setup.get_status'
  | 'setup.install'
  | 'page.get_state'
  | 'page.evaluate'
  | 'page.get_console'
  | 'page.handle_dialog'
  | 'page.wait_for_load_state'
  | 'page.get_storage'
  | 'sensitive.read'
  | 'page.get_text'
  | 'page.extract_content'
  | 'page.get_network'
  | 'network.export_har'
  | 'network.intercept.add'
  | 'network.intercept.remove'
  | 'network.intercept.list'
  | 'network.intercept.clear'
  | 'navigation.navigate'
  | 'navigation.reload'
  | 'navigation.go_back'
  | 'navigation.go_forward'
  | 'dom.query'
  | 'dom.baseline.create'
  | 'dom.baseline.compare'
  | 'dom.baseline.describe'
  | 'dom.baseline.release'
  | 'dom.describe'
  | 'dom.get_text'
  | 'dom.get_attributes'
  | 'dom.wait_for'
  | 'dom.find_by_text'
  | 'dom.find_by_role'
  | 'dom.get_html'
  | 'dom.get_accessibility_tree'
  | 'layout.get_box_model'
  | 'layout.hit_test'
  | 'styles.get_computed'
  | 'styles.get_matched_rules'
  | 'viewport.scroll'
  | 'viewport.resize'
  | 'input.click'
  | 'input.focus'
  | 'input.type'
  | 'input.fill'
  | 'input.press_key'
  | 'input.set_checked'
  | 'input.select_option'
  | 'input.hover'
  | 'input.drag'
  | 'input.touch'
  | 'input.perform'
  | 'input.scroll_into_view'
  | 'screenshot.capture_region'
  | 'screenshot.capture_element'
  | 'screenshot.capture_full_page'
  | 'screenshot.baseline.create'
  | 'screenshot.baseline.compare'
  | 'screenshot.baseline.release'
  | 'artifact.read'
  | 'artifact.delete'
  | 'patch.apply_styles'
  | 'patch.apply_dom'
  | 'patch.list'
  | 'patch.rollback'
  | 'patch.commit_session_baseline'
  | 'cdp.get_document'
  | 'cdp.get_dom_snapshot'
  | 'cdp.get_box_model'
  | 'cdp.get_computed_styles_for_node'
  | 'cdp.dispatch_key_event'
  | 'performance.get_metrics'
  | 'log.tail'
  | 'health.ping'
  | 'daemon.metrics';

export type CostClass = 'cheap' | 'moderate' | 'heavy' | 'extreme';

/** Browser connection selectors, independent of the machine destination and tab. */
export interface BrowserTarget {
  extensionId?: string;
  targetBrowser?: string;
  targetProfile?: string;
}

export interface BridgeMeta {
  /** Sent once per transport/session revision so active agents see policy changes on their next response. */
  access_settings?: AccessSettingsSnapshot;
  target_extension?: string;
  target_browser?: string;
  target_profile?: string;
  protocol_version?: string;
  token_budget?: number | null;
  transport_bytes?: number;
  /** Transport budget units, ceil(serialized UTF-8 bytes / 4). */
  transport_approx_tokens?: number;
  transport_cost_class?: CostClass;
  text_bytes?: number;
  /** @deprecated Only older extensions send this byte-derived transport diagnostic. */
  text_approx_tokens?: number;
  /** @deprecated Only older extensions send this transport classification. */
  text_cost_class?: CostClass;
  /** @deprecated Only older extensions send this estimate derived from base64 bytes. */
  image_approx_tokens?: number;
  image_bytes?: number;
  source?: BridgeRequestSource;
  mcp_era?: McpProtocolEra;
  caller?: BridgeCaller;
  response_bytes?: number;
  approx_tokens?: number;
  cost_class?: CostClass;
  debugger_backed?: boolean;
  budget_applied?: boolean;
  budget_truncated?: boolean;
  continuation_hint?: string | null;
  automatic_retry?: { attempt: 2; reason: 'retryable_error' };
  stale_recovery?: 'success' | 'failure';
  /** Agent session for sticky working-tab routing; unset callers share a default. */
  agent_session?: string;
  /** Set by the daemon on routed requests; caller values are always overwritten. */
  transport_owner?: string;
  /** Absolute daemon deadline; overwritten when a request is routed. */
  deadline_ms?: number;
  /** The routed daemon supports acknowledged artifact chunks. */
  artifact_ack?: boolean;
  /** Tab the request ran in. */
  tab_id?: number;
  /** How the tab was chosen: explicit tabId, the agent's working tab, or the active tab. */
  tab_routing?: 'explicit' | 'working' | 'active';
  /** Present when the user's active tab differs from the tab the request ran in. */
  active_tab_id?: number;
  [key: string]: unknown;
}

export type RecoveryScope = 'routedExtension' | 'daemon';

export type RecoveryEventKind =
  | 'automatic_mcp_retry'
  | 'stale_ref_recovery'
  | 'debugger_reattach'
  | 'content_script_reinjection'
  | 'native_host_reconnect'
  | 'request_outcome';

export interface RecoveryEventSummary {
  attempts: number;
  successes: number;
  failures: number;
  pending: number;
  saturated: boolean;
  successRate: number | null;
  failureRate: number | null;
  activeLoop: boolean;
  lastEventAt: number | null;
}

export interface RecoveryTelemetrySummary {
  scope: RecoveryScope;
  windowMs: number;
  bucketMs: number;
  loopWindowMs: number;
  loopThreshold: number;
  asOf: number;
  activeLoop: boolean;
  events: Record<RecoveryEventKind, RecoveryEventSummary>;
}

export interface BridgeParams {
  [key: string]: unknown;
}

export interface ProtocolDescribeParams {
  method?: BridgeMethod;
  group?: string;
  /** Literal, case-insensitive terms, not a regular expression. */
  query?: string;
  limit?: number;
  offset?: number;
}

export interface ElementTarget {
  elementRef?: string;
  target?: InputTarget;
}

export interface RuntimeCapabilityCall {
  method: BridgeMethod;
  params?: BridgeParams;
}

export interface RuntimeCapabilitiesParams {
  calls: RuntimeCapabilityCall[];
  executionMode?: InputExecutionMode;
  /** Chrome frame ID. Omission selects the top document. */
  frameId?: number;
}

export interface RuntimeCapability {
  method: BridgeMethod;
  executionMode: InputExecutionMode;
  status: 'available' | 'unavailable' | 'unknown';
  reason: string;
}

export interface RuntimeCapabilitiesResult {
  advisory: true;
  checkedAt: number;
  tabId: number | null;
  frameId: number;
  active: boolean | null;
  grant: { status: 'granted' | 'denied'; reason: string; settingsRevision: string };
  /** Eligibility only. Targets, arguments, ownership and dispatch checks still apply. */
  operations: RuntimeCapability[];
}

/** Canonical RPC input bindings. The catalog generator selects registry params
 * from these types; this does not create additional MCP tools or a JS runtime. */
export interface BridgeMethodParams {
  'access.request': AccessRequestParams;
  'access.wait_for_change': AccessWaitForChangeParams;
  'protocol.describe': ProtocolDescribeParams;
  'protocol.capabilities': RuntimeCapabilitiesParams;
  'skill.get_runtime_context': {};
  'setup.get_status': {};
  'setup.install': SetupInstallParams;
  'log.tail': LogTailParams;
  'health.ping': HealthPingParams;
  'daemon.metrics': {};
  'tabs.list': { query?: string; limit?: number; offset?: number };
  'tabs.create': TabCreateParams;
  'tabs.close': TabCloseParams;
  'tabs.activate': TabCloseParams;
  'page.get_state': {};
  'page.evaluate': EvaluateParams;
  'page.get_console': ConsoleParams;
  'page.handle_dialog': HandleDialogParams;
  'page.wait_for_load_state': WaitForLoadStateParams;
  'page.get_storage': StorageParams;
  'sensitive.read': SensitiveReadParams;
  'page.get_text': PageTextParams;
  'page.extract_content': ExtractContentParams;
  'page.get_network': NetworkParams;
  'network.export_har': HarExportParams;
  'network.intercept.add': NetworkInterceptAddParams;
  'network.intercept.remove': { ruleId: string };
  'network.intercept.list': {};
  'network.intercept.clear': {};
  'navigation.navigate': NavigationActionParams;
  'navigation.reload': NavigationActionParams;
  'navigation.go_back': NavigationActionParams;
  'navigation.go_forward': NavigationActionParams;
  'dom.query': DomQueryParams;
  'dom.baseline.create': DomBaselineCreateParams;
  'dom.baseline.compare': DomBaselineCompareParams;
  'dom.baseline.describe': DomBaselineHandleParams;
  'dom.baseline.release': DomBaselineHandleParams;
  'dom.describe': ElementTarget;
  'dom.get_text': ElementTarget & PageTextParams;
  'dom.get_attributes': ElementTarget & { attributes?: string[] };
  'dom.wait_for': WaitForParams;
  'dom.find_by_text': FindByTextParams;
  'dom.find_by_role': FindByRoleParams;
  'dom.get_html': GetHtmlParams;
  'dom.get_accessibility_tree': AccessibilityTreeParams;
  'layout.get_box_model': ElementTarget;
  'layout.hit_test': { x: number; y: number };
  'styles.get_computed': StyleQueryParams;
  'styles.get_matched_rules': StyleQueryParams;
  'viewport.scroll': ViewportActionParams;
  'viewport.resize': ViewportResizeParams;
  'input.click': InputActionParams;
  'input.focus': InputActionParams;
  'input.type': InputActionParams;
  'input.fill': InputActionParams;
  'input.press_key': InputActionParams;
  'input.set_checked': CheckedActionParams;
  'input.select_option': SelectActionParams;
  'input.hover': HoverParams;
  'input.drag': DragParams;
  'input.touch': TouchParams;
  'input.perform': PerformParams;
  'input.scroll_into_view': InputActionParams;
  'screenshot.capture_region': ScreenshotParams & VisualRect;
  'screenshot.capture_element': ScreenshotParams & ElementTarget;
  'screenshot.capture_full_page': ScreenshotParams;
  'screenshot.baseline.create': VisualBaselineCreateParams;
  'screenshot.baseline.compare': VisualBaselineCompareParams;
  'screenshot.baseline.release': VisualBaselineReleaseParams;
  'artifact.read': ArtifactReadParams;
  'artifact.delete': ArtifactDeleteParams;
  'patch.apply_styles': PatchOperationParams;
  'patch.apply_dom': PatchOperationParams;
  'patch.list': {};
  'patch.rollback': PatchOperationParams;
  'patch.commit_session_baseline': {};
  'cdp.get_document': {};
  'cdp.get_dom_snapshot': CdpDomSnapshotParams;
  'cdp.get_box_model': CdpNodeIdParams;
  'cdp.get_computed_styles_for_node': CdpNodeIdParams;
  'cdp.dispatch_key_event': CdpDispatchKeyEventParams;
  'performance.get_metrics': {};
  'webmcp.list_tools': Partial<WebMcpParams>;
  'webmcp.get_tool': Partial<WebMcpParams>;
  'webmcp.execute_tool': Partial<WebMcpParams>;
  'emulation.apply': {
    device?: string | BridgeParams;
    network?: string | BridgeParams;
    cpuRate?: number;
    locale?: string;
    timezoneId?: string;
    geolocation?: { latitude: number; longitude: number; accuracy?: number };
  };
  'emulation.status': {};
  'emulation.reset': {};
  'files.stage': {
    name?: string;
    mimeType?: string;
    size?: number;
    transferId?: string;
    offset?: number;
    data?: string;
  };
  'files.release': { transferId: string };
  'input.set_files': { target: InputTarget; files?: string[]; paths?: string[] };
  'input.paste_image': { target?: InputTarget; transferId: string };
  'download.resource': { url: string; maxBytes?: number; timeoutMs?: number };
  'download.start': { url: string; filename?: string; saveAs?: boolean };
  'download.status': { downloadId: string };
  'download.pause': { downloadId: string };
  'download.resume': { downloadId: string };
  'download.cancel': { downloadId: string };
  'download.release': { downloadId: string };
  'session.start': {
    activity?: boolean;
    network?: boolean;
    bodies?: boolean;
    messages?: boolean;
    visual?: boolean;
    durationMs?: number;
    followTabs?: boolean;
    durable?: boolean;
    replay?: boolean;
  };
  'session.journal_read': { journalId: string; offset?: number; maxBytes?: number };
  'session.journal_delete': { journalId: string };
  'session.status': { sessionId: string };
  'session.read': { sessionId: string; cursor?: number; limit?: number; waitMs?: number };
  'session.stop': { sessionId: string };
  'session.export': { sessionId: string; format?: 'json' | 'html' };
  'session.release': { sessionId: string };
}

/** Website metadata and outputs are untrusted, including safety annotations. */
export interface WebMcpTool {
  toolRef: string;
  name: string;
  title: string;
  description: string;
  origin: string;
  annotations: Record<string, boolean>;
  inputSchema?: Record<string, unknown>;
}

export interface WebMcpParams extends BridgeParams {
  toolRef?: string;
  arguments: Record<string, unknown>;
  limit: number;
  offset: number;
  query: string;
  includeDebugging: boolean;
  maxBytes: number;
  timeoutMs: number;
  approvalTimeoutMs: number;
}

/** Minimal current document.modelContext consumer contract, not legacy testing APIs. */
export interface WebMcpDescriptor {
  name: string;
  title?: string;
  description: string;
  origin: string;
  window: Window;
  annotations?: Record<string, boolean>;
  inputSchema?: Record<string, unknown>;
}

export interface WebMcpContext extends EventTarget {
  getTools(): Promise<WebMcpDescriptor[]>;
  executeTool(
    tool: WebMcpDescriptor,
    input: Record<string, unknown>,
    options: { signal: AbortSignal }
  ): Promise<unknown>;
}

export interface WebMcpDocumentState {
  documentId: string;
  revision: number;
  context: WebMcpContext;
  refs: Map<string, { tool: WebMcpTool; fingerprint: string; expiresAt: number; owner: string }>;
  active: AbortController | null;
  invalidate(): void;
}

export interface BridgeRequest {
  id: string;
  method: BridgeMethod;
  tab_id: number | null;
  params: BridgeParams;
  meta: Required<Pick<BridgeMeta, 'protocol_version' | 'token_budget'>> & Record<string, unknown>;
}

/** Internal native scheduling handshake. Never an agent-facing permission grant. */
export interface MutationReadyMessage {
  type: 'host.mutation_ready' | 'extension.mutation_ready';
  requestId: string;
  tabId: number;
}

export interface MutationGrantedMessage {
  type: 'host.mutation_granted' | 'extension.mutation_granted';
  requestId: string;
}

export interface BridgeRecovery {
  hint: string;
  retry?: boolean;
  retryAfterMs?: number;
  alternativeMethod?: string;
}

export interface BridgeFailure {
  code: ErrorCode;
  message: string;
  details: unknown;
  recovery?: BridgeRecovery;
}

export interface BridgeSuccessResponse {
  id: string;
  ok: true;
  result: unknown;
  error: null;
  meta: { protocol_version: string } & Record<string, unknown>;
}

export interface BridgeFailureResponse {
  id: string;
  ok: false;
  result: null;
  error: BridgeFailure;
  meta: { protocol_version: string } & Record<string, unknown>;
}

export type BridgeResponse = BridgeSuccessResponse | BridgeFailureResponse;

export interface BudgetOptions {
  maxNodes?: number;
  maxDepth?: number;
  textBudget?: number;
  includeBbox?: boolean;
  attributeAllowlist?: string[];
}

export interface Budget {
  maxNodes: number;
  maxDepth: number;
  textBudget: number;
  includeBbox: boolean;
  attributeAllowlist: string[];
}

export interface DomQueryParams extends BudgetOptions {
  selector?: string;
  withinRef?: string | null;
  budget?: BudgetOptions;
}

export interface NormalizedDomQuery extends BridgeParams {
  selector: string;
  withinRef: string | null;
  budget: Budget;
}

export interface DomBaselineCreateParams {
  selector?: string;
  maxNodes?: number;
  maxDepth?: number;
  textBudget?: number;
  attributeAllowlist?: string[];
}

export interface NormalizedDomBaselineCreateParams extends BridgeParams {
  selector: string;
  maxNodes: number;
  maxDepth: number;
  textBudget: number;
  attributeAllowlist: string[];
}

export interface DomBaselineCompareParams {
  baselineId?: string;
  maxChanges?: number;
}

export interface NormalizedDomBaselineCompareParams extends BridgeParams {
  baselineId: string;
  maxChanges: number;
}

export interface DomBaselineHandleParams {
  baselineId?: string;
}

export interface NormalizedDomBaselineHandleParams extends BridgeParams {
  baselineId: string;
}

export interface DomBaselineOptions {
  maxNodes: number;
  maxDepth: number;
  textBudget: number;
  attributeAllowlist: string[];
}

export interface DomBaselineScope {
  windowId: number;
  tabId: number;
  frameId: number;
  documentToken: string;
  selector: string;
  representation: 'semantic-dom-v1';
}

export interface DomBaselineSnapshotStats {
  nodeCount: number;
  byteLength: number;
  digest: string;
}

export interface DomBaselineDescriptor {
  baselineId: string;
  createdAt: string;
  expiresAt: string;
  scope: DomBaselineScope;
  options: DomBaselineOptions;
  snapshot: DomBaselineSnapshotStats;
  evicted?: Array<{
    baselineId: string;
    reason: 'per_tab_quota' | 'global_quota';
  }>;
}

export type DomBaselineCreateResult = DomBaselineDescriptor;
export type DomBaselineDescribeResult = DomBaselineDescriptor;

export interface DomBaselineSemanticState {
  disabled?: boolean;
  checked?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  pressed?: boolean | 'mixed';
  hidden?: boolean;
}

export interface DomBaselineSemanticNodeEvidence {
  tag: string;
  role: string | null;
  name: string | null;
  text: string;
  attributes: Record<string, string>;
  depth: number;
  state?: DomBaselineSemanticState;
}

export type DomBaselineNodeEvidence = DomBaselineSemanticNodeEvidence;

export interface DomBaselineChangedNode {
  fields: string[];
  before: DomBaselineSemanticNodeEvidence;
  after: DomBaselineSemanticNodeEvidence;
}

export interface DomBaselineNodeLocation {
  ancestry: string[];
  order: number;
}

export interface DomBaselineMovedNode {
  node: DomBaselineSemanticNodeEvidence;
  from: DomBaselineNodeLocation;
  to: DomBaselineNodeLocation;
}

export interface DomBaselineChangeCounts {
  added: number;
  removed: number;
  changed: number;
  moved: number;
  unchanged: number;
  total: number;
}

export interface DomBaselineReturnedCounts {
  added: number;
  removed: number;
  changed: number;
  moved: number;
  total: number;
}

export interface DomBaselineCompareResult {
  baselineId: string;
  equal: boolean;
  comparedAt: string;
  counts: DomBaselineChangeCounts;
  returnedCounts: DomBaselineReturnedCounts;
  added: DomBaselineSemanticNodeEvidence[];
  removed: DomBaselineSemanticNodeEvidence[];
  changed: DomBaselineChangedNode[];
  moved: DomBaselineMovedNode[];
  truncated: boolean;
  omittedChanges: number;
  ambiguity: {
    count: number;
    examples: DomBaselineSemanticNodeEvidence[];
  };
  guidance: string;
}

export interface DomBaselineReleaseResult {
  baselineId: string;
  released: boolean;
}

export interface DomFindResult {
  found: boolean;
  nodes: Record<string, unknown>[];
  count: number;
  scanned: number;
  truncated: boolean;
  truncationReason: 'maxResults' | 'scanLimit' | null;
}

export interface StyleQueryParams {
  elementRef?: string;
  target?: InputTarget;
  properties?: string[];
}

export interface NormalizedStyleQuery extends BridgeParams {
  elementRef: string;
  target: InputTarget;
  properties: string[];
}

export interface InputTarget {
  elementRef?: string;
  /** CSS selector; with a locator it narrows the locator's candidates. */
  selector?: string;
  /** ARIA role, e.g. "button" or "textbox". */
  role?: string;
  /** Accessible name (substring, case-insensitive unless exact). */
  name?: string;
  /** Visible text of the innermost matching element. */
  text?: string;
  /** Associated label text for form controls. */
  label?: string;
  placeholder?: string;
  /** data-testid / data-test-id / data-test / data-qa value. */
  testId?: string;
  exact?: boolean;
  /** Zero-based index among visible locator matches. */
  nth?: number;
}

export interface InputWaitObserveParams {
  /** Wait up to this long for the target to exist and become actionable (0 disables). */
  timeoutMs?: number;
  /** Report post-action effects; true or { settleMs }. Defaults on for click/press_key/select/check. */
  observe?: boolean | { settleMs?: number } | null;
}

/** auto picks cdp only when trusted input is likely required (or the debugger is already attached). */
export type InputExecutionMode = 'dom' | 'cdp' | 'auto';

export interface InputResolutionMetadata {
  strategy:
    | 'elementRef'
    | 'selector-first'
    | 'selector-ranked'
    | 'locator-first'
    | 'locator-ranked'
    | 'stale-recovery';
  candidateCount: number;
  evaluatedCount: number;
  scrolled: boolean;
  hitTest: 'target' | 'descendant' | 'none' | 'not-required';
  recovered: boolean;
  oldRef?: string;
  newRef?: string;
  matchedFields?: string[];
  confidenceBasis?: string;
  /** Time spent waiting for the target to become actionable. */
  waitedMs?: number;
}

export interface InputExecutionMetadata {
  requestedMode: InputExecutionMode;
  actualMode: InputExecutionMode;
  fallbackReason: null;
  debuggerUsed: boolean;
  targetCoordinates?: { x: number; y: number };
}

export interface InputObservationStatus {
  status: 'not_requested' | 'completed' | 'unavailable' | 'interrupted' | 'failed';
  reason?:
    | 'not_started'
    | 'start_failed'
    | 'finish_failed'
    | 'expired'
    | 'navigation'
    | 'navigation_signal'
    | 'action_interrupted'
    | 'unsupported';
  /** Guard interruption after acknowledged dispatch. Never includes dialog text. */
  interruption?: { code: ErrorCode; dialogId?: string };
}

export interface InputAftermath {
  /** completed means the input routine returned, not that an application outcome succeeded. */
  dispatch: 'not_started' | 'completed' | 'uncertain';
  observation: InputObservationStatus;
  /** Individual input effects/read-back never verify application postconditions. Use input.perform outcomes. */
  verification: 'not_requested';
}

export interface InputActionParams extends InputWaitObserveParams {
  target?: InputTarget;
  button?: 'left' | 'middle' | 'right';
  clickCount?: number;
  text?: string;
  value?: string;
  mode?: 'auto' | 'setter' | 'keystrokes';
  clear?: boolean;
  submit?: boolean;
  key?: string;
  modifiers?: string[];
  holdMs?: number;
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export interface NormalizedInputAction extends BridgeParams {
  target: InputTarget;
  button: 'left' | 'middle' | 'right';
  clickCount: number;
  text: string;
  value: string;
  mode: 'auto' | 'setter' | 'keystrokes';
  clear: boolean;
  submit: boolean;
  key: string;
  modifiers: string[];
  holdMs: number;
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

// Nullable fields let already-normalized params pass through normalization again.
export interface TouchPositionParams {
  target?: InputTarget | null;
  x?: number | null;
  y?: number | null;
}

export interface TouchPointParams extends TouchPositionParams {
  to?: TouchPositionParams | null;
}

export interface TouchParams {
  points?: TouchPointParams[];
  holdMs?: number;
  moveSteps?: number;
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export type NormalizedTouchPosition =
  | { target: InputTarget; x: null; y: null }
  | { target: null; x: number; y: number };

export type NormalizedTouchPoint = NormalizedTouchPosition & {
  to: NormalizedTouchPosition | null;
};

export interface NormalizedTouchParams extends BridgeParams {
  points: NormalizedTouchPoint[];
  holdMs: number;
  moveSteps: number;
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

export type PerformDispatchMethod =
  | 'input.click'
  | 'input.focus'
  | 'input.type'
  | 'input.fill'
  | 'input.press_key'
  | 'input.set_checked'
  | 'input.select_option'
  | 'input.hover'
  | 'input.drag'
  | 'input.touch'
  | 'input.scroll_into_view'
  | 'viewport.scroll'
  | 'dom.wait_for'
  | 'page.wait_for_load_state'
  | 'page.get_state'
  | 'page.get_text'
  | 'dom.query'
  | 'dom.get_text'
  | 'dom.get_accessibility_tree'
  | 'navigation.navigate';

export type PerformStepMethod = PerformDispatchMethod | 'capture' | 'choose';
export type PerformCaptureMatch = 'exact' | 'normalized' | 'caseInsensitive';
export type PerformCaptureUntil = 'nonEmpty' | 'changed' | 'expected';

export interface PerformCaptureParams extends ElementTarget {
  as: string;
  selector?: string;
  equals?: string;
  /** Applies to equals, wait conditions and all choices from this capture. Default: normalized. */
  match?: PerformCaptureMatch;
  /** Omit both wait parameters for a single read. changed reads a baseline before the preceding step. */
  until?: PerformCaptureUntil;
  /** Integer from 1 to the sequence timeout. Alone implies nonEmpty; until alone defaults to at most 5000 ms. */
  timeoutMs?: number;
}

/** Method parameters can be nested in params or supplied inline (see PerformCaptureParams). */
export interface PerformStepParams extends BridgeParams {
  method?: string;
  params?: Record<string, unknown>;
  delayMs?: number | null;
  atMs?: number | null;
}

export interface PerformParams {
  steps?: PerformStepParams[];
  executionMode?: InputExecutionMode;
  timeoutMs?: number;
  continueOnError?: boolean;
  returnLastResult?: boolean;
  /** All conditions must be observed; network capture is armed before the first step. */
  outcomes?: PerformOutcomeParams[];
}

export type PerformOutcomeParams =
  | ({ kind: 'dom' } & WaitForParams)
  | ({ kind: 'url' } & Pick<WaitForLoadStateParams, 'url' | 'urlMatch'>)
  | {
      kind: 'network';
      urlPattern: string;
      method?: string | null;
      statusMin?: number;
      statusMax?: number;
    };

export type NormalizedPerformOutcome =
  | ({ kind: 'dom' } & NormalizedWaitForParams)
  | ({ kind: 'url' } & NormalizedWaitForLoadStateParams)
  | {
      kind: 'network';
      urlPattern: string;
      method: string | null;
      statusMin: number;
      statusMax: number;
    };

export interface PerformOutcomeResult {
  index: number;
  kind: 'dom' | 'url' | 'network';
  status: 'matched' | 'failed' | 'timeout' | 'interrupted';
  evidence?: Record<string, unknown>;
}

export interface NormalizedPerformCaptureParams extends BridgeParams {
  as: string;
  target: InputTarget;
  match: PerformCaptureMatch;
  equals?: string;
  until?: PerformCaptureUntil;
  timeoutMs?: number;
}

export type NormalizedPerformStep = {
  delayMs: number;
  atMs: number | null;
} & (
  | { method: PerformDispatchMethod; params: Record<string, unknown> }
  | { method: 'capture'; params: NormalizedPerformCaptureParams }
  | {
      method: 'choose';
      params: BridgeParams & { from: string; cases: Record<string, NormalizedPerformStep> };
    }
);

export interface NormalizedPerformParams extends BridgeParams {
  steps: NormalizedPerformStep[];
  timeoutMs: number;
  continueOnError: boolean;
  returnLastResult: boolean;
  outcomes?: NormalizedPerformOutcome[];
}

export type PerformLastResult = {
  index: number;
  method: PerformStepMethod;
  /** Original case key when a choose step produced this result. */
  case?: string;
  byteLength: number;
} & ({ truncated: false; result: unknown } | { truncated: true; maxBytes: number });

export interface PerformStepFailure {
  index: number;
  method: PerformStepMethod;
  code: string;
  message: string;
  details?: unknown;
}

export interface PerformResult {
  performed: true;
  completed: number;
  total: number;
  elapsedMs: number;
  startedAtMs: number[];
  failures: PerformStepFailure[];
  lastResult?: PerformLastResult;
  /** Complete visible text in original case; whitespace is normalized unless match is exact. */
  captures?: Record<string, string>;
  /** Present only for explicitly requested outcomes. Never inferred from input effects or read-back. */
  verified?: boolean;
  outcomes?: PerformOutcomeResult[];
}

export interface CdpDispatchKeyEventParams {
  key?: string;
  code?: string;
  modifiers?: string[] | number;
}

export interface CdpNodeIdParams {
  nodeId?: number;
}

export interface CdpDomSnapshotParams {
  computedStyles?: string[];
}

export interface NormalizedCdpDispatchKeyEventParams extends BridgeParams {
  key: string;
  code: string;
  modifiers: string[] | number;
}

export interface NormalizedCdpNodeIdParams extends BridgeParams {
  nodeId: number;
}

export interface NormalizedCdpDomSnapshotParams extends BridgeParams {
  computedStyles: string[];
}

export interface CheckedActionParams extends InputWaitObserveParams {
  target?: InputTarget;
  checked?: boolean;
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export interface NormalizedCheckedAction extends BridgeParams {
  target: InputTarget;
  checked: boolean;
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

export interface SelectActionParams extends InputWaitObserveParams {
  target?: InputTarget;
  values?: string[];
  labels?: string[];
  indexes?: number[];
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export interface NormalizedSelectAction extends BridgeParams {
  target: InputTarget;
  values: string[];
  labels: string[];
  indexes: number[];
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

export interface ViewportActionParams {
  target?: InputTarget;
  top?: number;
  left?: number;
  behavior?: 'auto' | 'smooth' | 'instant';
  relative?: boolean;
}

export interface NormalizedViewportAction extends BridgeParams {
  target: InputTarget;
  top: number;
  left: number;
  behavior: 'auto' | 'smooth';
  relative: boolean;
}

export interface NavigationActionParams {
  url?: string;
  waitForLoad?: boolean;
  timeoutMs?: number;
}

export interface NormalizedNavigationAction extends BridgeParams {
  url: string;
  waitForLoad: boolean;
  timeoutMs: number;
}

export interface PatchOperationParams {
  patchId?: string | null;
  target?: Record<string, unknown>;
  operation?: string | null;
  name?: string | null;
  declarations?: Record<string, string>;
  value?: unknown;
  important?: boolean;
  verify?: boolean;
}

export interface NormalizedPatchOperation extends BridgeParams {
  patchId: string | null;
  target: Record<string, unknown>;
  operation: string | null;
  name: string | null;
  declarations: Record<string, string>;
  value: unknown;
  important: boolean;
  verify: boolean;
}

export interface McpClientStatus {
  key: string;
  label: string;
  detected: boolean;
  configPath: string;
  configExists: boolean;
  configured: boolean;
  /** Configured, but the command or arguments name a missing absolute path. */
  stale?: boolean;
}

export interface SkillInstallationStatus {
  name: string;
  path: string;
  exists: boolean;
  managed: boolean;
  version: string | null;
}

export interface SkillTargetStatus {
  key: string;
  label: string;
  detected: boolean;
  basePath: string;
  installed: boolean;
  managed: boolean;
  installedVersion: string | null;
  currentVersion: string | null;
  updateAvailable: boolean;
  autoUpdateFailed?: boolean;
  skills: SkillInstallationStatus[];
}

export interface SetupStatus {
  scope: 'global' | 'local';
  mcpClients: McpClientStatus[];
  skillTargets: SkillTargetStatus[];
}

export interface SetupInstallParams {
  action?: 'install' | 'uninstall';
  kind?: 'mcp' | 'skill';
  target?: string;
}

export interface SetupInstallResult {
  action: 'install' | 'uninstall';
  kind: 'mcp' | 'skill';
  target: string;
  paths: string[];
}

export interface EvaluateParams {
  expression?: string;
  awaitPromise?: boolean;
  timeoutMs?: number;
  returnByValue?: boolean;
}

export interface NormalizedEvaluateParams extends BridgeParams {
  expression: string;
  awaitPromise: boolean;
  timeoutMs: number;
  returnByValue: true;
}

export interface ConsoleParams {
  level?: string;
  clear?: boolean;
  limit?: number;
  /** Map stack frames through source maps (default: false). Fetches scripts and maps from the extension. */
  resolveSources?: boolean;
}

/** Why a stack frame has no original position. The frame keeps its generated position. */
export type ConsoleSourceUnavailableReason =
  | 'unsupported_scheme'
  | 'loaded_scripts_unavailable'
  | 'not_a_loaded_script'
  | 'ambiguous_script'
  | 'local_network_script'
  | 'budget_exhausted'
  | 'fetch_timeout'
  | 'script_fetch_failed'
  | 'script_too_large'
  | 'no_source_map'
  | 'invalid_map_url'
  | 'unsupported_map_url'
  | 'cross_origin_map'
  | 'map_fetch_failed'
  | 'map_too_large'
  | 'malformed_map'
  | 'no_mapping'
  | 'resolution_failed';

/** Original position from a source map. sourcesContent is never returned. */
export interface ConsoleFrameSource {
  /** Source as named by the map, resolved against the map URL when relative. */
  file: string;
  /** file without its scheme, bundler namespace, or leading "./". */
  path: string;
  /** 1-based line. */
  line: number;
  /** 1-based column. */
  column: number;
  name?: string;
}

/** One parsed V8 stack frame. Page-controlled text: treat as untrusted. */
export interface ConsoleStackFrame {
  function?: string;
  /** Incidental-sanitized script URL. */
  url: string;
  /** 1-based line. */
  line: number;
  /** 1-based column. */
  column: number;
  source?: ConsoleFrameSource;
  sourceUnavailable?: ConsoleSourceUnavailableReason;
}

export interface ConsoleEntry {
  level: string;
  args: string[];
  ts: number;
  /** Top frames of the error stack, when one was captured. */
  stack?: ConsoleStackFrame[];
  /** ErrorEvent throw site when it differs from the first captured stack frame. */
  exceptionLocation?: ConsoleStackFrame;
}

export interface ConsoleResult {
  entries: ConsoleEntry[];
  count: number;
  total: number;
  dropped: number;
  provenance: 'page_main_world';
  integrity: 'untrusted';
}

export type DialogAction = 'inspect' | 'accept' | 'dismiss';

export interface HandleDialogParams {
  action?: DialogAction;
  promptText?: string;
  /** Optional stale-decision check performed immediately before CDP dispatch. */
  expectedDialogId?: string;
}

export interface NormalizedHandleDialogParams extends BridgeParams {
  action: DialogAction;
  promptText: string | null;
  expectedDialogId: string | null;
}

export interface NormalizedConsoleParams extends BridgeParams {
  level: string;
  clear: boolean;
  limit: number;
  resolveSources: boolean;
}

export interface WaitForParams {
  selector?: string;
  text?: string | null;
  state?: 'attached' | 'detached' | 'visible' | 'hidden';
  timeoutMs?: number;
}

export interface NormalizedWaitForParams extends BridgeParams {
  selector: string;
  text: string | null;
  state: 'attached' | 'detached' | 'visible' | 'hidden';
  timeoutMs: number;
}

export interface FindByTextParams {
  text?: string;
  exact?: boolean;
  selector?: string;
  maxResults?: number;
  includeHidden?: boolean;
}

export interface NormalizedFindByTextParams extends BridgeParams {
  text: string;
  exact: boolean;
  selector: string;
  maxResults: number;
  includeHidden: boolean;
}

export interface FindByRoleParams {
  role?: string;
  name?: string;
  exact?: boolean;
  selector?: string;
  maxResults?: number;
  includeHidden?: boolean;
}

export interface NormalizedFindByRoleParams extends BridgeParams {
  role: string;
  name: string;
  exact: boolean;
  selector: string;
  maxResults: number;
  includeHidden: boolean;
}

export interface GetHtmlParams {
  elementRef?: string;
  target?: InputTarget;
  outer?: boolean;
  maxLength?: number;
  /** Serialize a copy without scripts, styles, SVG, frames, comments, hidden
   * subtrees, or non-semantic attributes. Allows a larger maxLength. */
  prune?: boolean;
}

export interface NormalizedGetHtmlParams extends BridgeParams {
  elementRef: string;
  target: InputTarget;
  outer: boolean;
  maxLength: number;
  prune: boolean;
}

export interface HoverParams extends InputWaitObserveParams {
  target?: InputTarget;
  duration?: number;
  modifiers?: string[];
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export interface NormalizedHoverParams extends BridgeParams {
  target: InputTarget;
  duration: number;
  modifiers: string[];
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

export interface DragParams extends InputWaitObserveParams {
  source?: InputTarget;
  destination?: InputTarget;
  offsetX?: number;
  offsetY?: number;
  executionMode?: InputExecutionMode;
  recoverStale?: boolean;
}

export interface NormalizedDragParams extends BridgeParams {
  source: InputTarget;
  destination: InputTarget;
  offsetX: number;
  offsetY: number;
  executionMode: InputExecutionMode;
  recoverStale: boolean;
}

/** local and session list Web Storage keys; indexeddb lists
 * metadata only. No type returns values. */
export type StorageType = 'local' | 'session' | 'indexeddb';

export interface StorageParams {
  type?: StorageType;
  /** local and session only. */
  keys?: string[];
}

export interface NormalizedStorageParams extends BridgeParams {
  type: StorageType;
  keys: string[] | null;
}

export interface IndexedDbIndexMetadata {
  name: string;
  keyPath: string | string[];
  unique: boolean;
  multiEntry: boolean;
}

export interface IndexedDbStoreMetadata {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: IndexedDbIndexMetadata[];
  /** Record count, or null when counting hit the time bound. */
  count: number | null;
}

/** Why one database's metadata is missing: the open waited past its bound
 * (another connection holds a version change), the database disappeared after
 * listing (its creation was aborted), or Chrome refused the open. */
export type IndexedDbDatabaseError = 'open_timeout' | 'database_missing' | 'open_failed';

export interface IndexedDbDatabaseMetadata {
  name: string;
  version: number;
  stores: IndexedDbStoreMetadata[];
  storeCount: number;
  error?: IndexedDbDatabaseError;
}

export type IndexedDbIncompleteReason =
  | 'time_budget'
  | 'database_limit'
  | 'store_limit'
  | 'database_error'
  | 'databases_timeout';

/** IndexedDB metadata for one frame's own storage origin and partition. */
export interface IndexedDbFrameMetadata {
  frameId: number;
  origin: string;
  /** False when this document cannot use IndexedDB (opaque origin, blocked by policy). */
  available: boolean;
  databases: IndexedDbDatabaseMetadata[];
  total: number;
  incomplete: IndexedDbIncompleteReason[];
}

export interface IndexedDbStorageResult {
  type: 'indexeddb';
  /** One entry per scriptable frame, top document first. Never merged across frames. */
  frames: IndexedDbFrameMetadata[];
  /** Child frames whose content script did not answer in time. */
  incompleteFrames?: number[];
}

export interface WebStorageResult {
  type: 'local' | 'session';
  entries: Array<{ key: string; present: boolean }>;
  count: number;
  total: number;
  truncated: boolean;
}

export type StorageResult = WebStorageResult | IndexedDbStorageResult;

export type SensitiveStorageSource = 'local_storage' | 'session_storage';
/** Sources gated by source-specific access settings and refused over a
 * remote destination unless the browser machine opts in. */
export type SensitiveGatedSource = 'response_body' | 'indexeddb';
export type SensitiveReadSource = SensitiveStorageSource | SensitiveGatedSource;
export type SensitiveBodyEncoding = 'text' | 'base64';

export interface SensitiveStorageReadParams {
  source: SensitiveStorageSource;
  key: string;
}

export interface SensitiveResponseBodyReadParams {
  source: 'response_body';
  /** requestId of a page.get_network source=cdp entry from this tab's capture. */
  requestId: string;
  /** text (default) rejects binary bodies; base64 returns any body as base64. */
  encoding?: SensitiveBodyEncoding;
}

/** IndexedDB date key: milliseconds since the UNIX epoch. */
export interface IndexedDbDateKey {
  type: 'date';
  value: number;
}

/** A JSON-expressible IndexedDB key. Strings and finite numbers map directly;
 * dates use IndexedDbDateKey; arrays hold those, one level deep. Binary and
 * nested array keys are not supported. */
export type IndexedDbKey =
  | string
  | number
  | IndexedDbDateKey
  | Array<string | number | IndexedDbDateKey>;

export interface SensitiveIndexedDbReadParams {
  source: 'indexeddb';
  /** Exact database name from page.get_storage type=indexeddb. */
  database: string;
  /** Exact object store name. */
  store: string;
  /** Primary key of the record. */
  key: IndexedDbKey;
  /** Frame whose origin owns the database, from the listing; default 0 (top document). */
  frameId?: number;
}

/** Discriminated on source; each source declares its own exact locator. */
export type SensitiveReadParams =
  | SensitiveStorageReadParams
  | SensitiveResponseBodyReadParams
  | SensitiveIndexedDbReadParams;

export interface NormalizedSensitiveStorageReadParams extends BridgeParams {
  source: SensitiveStorageSource;
  key: string;
  maxBytes: number;
}

export interface NormalizedSensitiveResponseBodyReadParams extends BridgeParams {
  source: 'response_body';
  requestId: string;
  encoding: SensitiveBodyEncoding;
  maxBytes: number;
}

export interface NormalizedSensitiveIndexedDbReadParams extends BridgeParams {
  source: 'indexeddb';
  database: string;
  store: string;
  key: IndexedDbKey;
  frameId: number;
  maxBytes: number;
}

export type NormalizedSensitiveReadParams =
  | NormalizedSensitiveStorageReadParams
  | NormalizedSensitiveResponseBodyReadParams
  | NormalizedSensitiveIndexedDbReadParams;

export interface SensitiveStorageReadResult {
  source: SensitiveStorageSource;
  value: string;
  exact: true;
}

export interface SensitiveResponseBodyReadResult {
  source: 'response_body';
  requestId: string;
  body: string;
  encoding: SensitiveBodyEncoding;
  mimeType: string;
  /** Decoded body size in bytes, at most 262,144. */
  bytes: number;
  exact: true;
}

export interface SensitiveIndexedDbReadResult {
  source: 'indexeddb';
  frameId: number;
  database: string;
  store: string;
  /** The record as JSON. Values JSON cannot carry (Blob, File, ArrayBuffer,
   * typed arrays, Map, Set, Date, BigInt, non-finite numbers, undefined, cycles)
   * are replaced, wherever they are nested, by {"$bbxType": name, ...} with a
   * type and size description; binary contents are never returned. */
  value: unknown;
  /** Number of values replaced by a $bbxType description. */
  described: number;
  /** UTF-8 size of the JSON value, at most 262,144. */
  bytes: number;
  exact: true;
}

export type SensitiveReadResult =
  | SensitiveStorageReadResult
  | SensitiveResponseBodyReadResult
  | SensitiveIndexedDbReadResult;

export type ExtractContentFormat = 'text' | 'markdown';
export type ExtractContentConsistency = 'best_effort' | 'settled';
export type ExtractContentSource = 'readability' | 'semantic-root' | 'body';
export type ScreenshotFormat = 'png' | 'jpeg' | 'webp';
export type ScreenshotDelivery = 'auto' | 'inline' | 'artifact';
export type ArtifactKind = 'screenshot' | 'har' | 'resource';

export interface ExtractContentParams {
  format?: ExtractContentFormat;
  selector?: string;
  includeMetadata?: boolean;
  consistency?: ExtractContentConsistency;
  textBudget?: number;
  settleTimeoutMs?: number;
}

export interface NormalizedExtractContentParams extends BridgeParams {
  format: ExtractContentFormat;
  selector: string | null;
  includeMetadata: boolean;
  consistency: ExtractContentConsistency;
  textBudget: number;
  settleTimeoutMs: number;
}

export interface ScreenshotParams extends BridgeParams {
  format?: ScreenshotFormat;
  quality?: number;
  delivery?: ScreenshotDelivery;
  scale?: number;
}

/** Coordinates are viewport CSS pixels on input, screenshot pixels for evidence. */
export interface VisualRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Content-free lifecycle signal. Native must discard pixels even if no further compare is requested. */
export interface VisualBaselineInvalidationMessage {
  type: 'host.visual_baseline_invalidated' | 'extension.visual_baseline_invalidated';
  tabId: number;
}

export interface VisualBaselineCreateParams {
  /** Choose a complete component, including labels, or supply rect. Exactly one is required. */
  selector?: string;
  rect?: VisualRect;
}

export type VisualBaselineFallback = 'summary' | 'current';

export interface VisualBaselineCompareParams {
  baselineId: string;
  /** Advance only after comparable unchanged/cropped/current-image evidence. Never on a suppressed diff. Default false. Does not extend expiry. */
  advance?: boolean;
  /** Include before evidence in useful crops, default true. Explicit current fallback is after-only. */
  includeBefore?: boolean;
  /** Default summary: omit images when a compact diff is not useful or coordinates changed. current explicitly requests at most one full current scoped image instead. */
  fallback?: VisualBaselineFallback;
}

export interface VisualBaselineReleaseParams {
  baselineId: string;
}

export interface VisualFrameScope {
  tabId: number;
  windowId: number;
  documentId: string;
  rect: VisualRect;
  viewportWidth: number;
  viewportHeight: number;
  scrollX: number;
  scrollY: number;
  devicePixelRatio: number;
  viewportScale: number;
  visualViewportX: number;
  visualViewportY: number;
  visualViewportWidth: number;
  visualViewportHeight: number;
}

/** Internal renderer response. Native Go retains and compares pixels, never the model. */
export interface VisualCaptureFrame {
  image: string;
  capturedAt: string;
  scope: VisualFrameScope;
  /** Bounded complete semantic component rectangles in viewport CSS pixels. */
  contexts: VisualRect[];
}

export interface VisualBaselineDescriptor {
  baselineId: string;
  createdAt: string;
  expiresAt: string;
  scope: VisualFrameScope;
  dimensions: { width: number; height: number };
}

export interface VisualEvidenceImage {
  phase: 'before' | 'after';
  image: string;
  /** Rectangle within the original capture, in screenshot pixels. */
  rect: VisualRect;
}

export interface VisualBaselineCompareResult {
  baselineId: string;
  status: 'unchanged' | 'changed' | 'diff_not_useful' | 'not_comparable';
  comparable: boolean;
  equal: boolean | null;
  changedPixels: number | null;
  changedPixelRatio: number | null;
  /** Bounding rectangle of exact changed pixels, in original screenshot pixels. Not a semantic location. */
  changedRect: VisualRect | null;
  /** Area of the context-expanded candidate crop divided by full scope area, before evidence suppression. */
  cropAreaRatio: number | null;
  strategy: 'none' | 'crop' | 'full';
  reason: string;
  advanced: boolean;
  requiresNewBaseline: boolean;
  beforeScope: VisualFrameScope;
  afterScope: VisualFrameScope;
  dimensions: { width: number; height: number };
  images: VisualEvidenceImage[];
  guidance: string;
}

export interface NormalizedScreenshotParams extends BridgeParams {
  format: ScreenshotFormat;
  quality: number | null;
  delivery: ScreenshotDelivery;
  scale: number;
}

export interface ArtifactDescriptor<K extends ArtifactKind = ArtifactKind> {
  artifactId: string;
  kind: K;
  mimeType: string;
  byteLength: number;
  sha256: string;
  chunkSize: number;
  chunkCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface ScreenshotMetadata {
  context?: {
    startedAt: string;
    capturedAt: string;
    tabId: number;
    tabActive: boolean | null;
    windowFocused: boolean | null;
    visibility: 'visible' | 'hidden' | null;
    documentFocused: boolean | null;
    rectSpace: 'viewport-css' | 'document-css';
    pageClip: { x: number; y: number; width: number; height: number; scale: number };
    source: 'cdp-renderer';
  };
  mimeType: `image/${ScreenshotFormat}`;
  format: ScreenshotFormat;
  byteLength: number;
  dimensions: { width: number; height: number };
  rect: { x: number; y: number; width: number; height: number; scale: number };
  complete: boolean;
  clipped: boolean;
}

export type ScreenshotResult =
  | (ScreenshotMetadata & { delivery: 'inline'; image: string })
  | (ScreenshotMetadata & {
      delivery: 'artifact';
      artifact: ArtifactDescriptor<'screenshot'>;
    });

export interface ArtifactReadParams extends BridgeParams {
  artifactId?: string;
  offset?: number;
  maxBytes?: number;
}

export interface NormalizedArtifactReadParams extends BridgeParams {
  artifactId: string;
  offset: number;
  maxBytes: number;
}

export interface ArtifactDeleteParams extends BridgeParams {
  artifactId?: string;
}

export interface ExtractContentResult {
  format: ExtractContentFormat;
  content: string;
  title?: string;
  byline?: string;
  excerpt?: string;
  siteName?: string;
  source: ExtractContentSource;
  root?: { tag: string; selector?: string };
  length: number;
  truncated: boolean;
  omitted: number;
  settlement?: { requested: boolean; quietMs: number; timedOut: boolean };
}

export interface WaitForLoadStateParams {
  waitForLoad?: boolean;
  timeoutMs?: number;
  url?: string | null;
  urlMatch?: 'exact' | 'contains' | 'regex' | null;
}

export interface NormalizedWaitForLoadStateParams extends BridgeParams {
  waitForLoad: boolean;
  timeoutMs: number;
  url: string | null;
  urlMatch: 'exact' | 'contains' | 'regex' | null;
}

export interface TabCreateParams {
  url?: string;
  active?: boolean;
  /**
   * Close this agent-opened tab after this many milliseconds without agent
   * requests to it: cleanup for scratch tabs an agent leaves behind. Default 15
   * minutes; otherwise 5 minutes to 24 hours. Pass 0 when the user asked for the
   * tab: BBX then never closes it, including when access ends. Close scratch tabs
   * with tabs.close as soon as the work is done.
   */
  idleTtlMs?: number;
}

export interface NormalizedTabCreateParams extends BridgeParams {
  url: string;
  active: boolean;
  idleTtlMs: number;
}

export interface TabCloseParams {
  tabId?: number;
}

export interface NormalizedTabCloseParams extends BridgeParams {
  tabId: number;
}

export interface AccessibilityTreeParams {
  selector?: string;
  /** CDP depth counts raw AX edges before filtering, including ignored nodes; the unscoped root is depth 0. */
  maxDepth?: number;
  maxNodes?: number;
  compact?: boolean;
  interactiveOnly?: boolean;
  /** cdp (default): Chrome's AX tree via the debugger. dom: content-script outline with elementRefs, no debugger. */
  source?: 'cdp' | 'dom';
  /** outline: one compact `- role "name" [ref]` line per node (default for source=dom). */
  format?: 'tree' | 'outline';
  /** DOM only, opt-in document-local scoping. selector takes precedence. */
  scope?: 'auto' | 'modal' | 'main' | 'document';
  /** DOM only, literal case-insensitive substring of role or accessible name. */
  find?: string;
  /** Semantic siblings on either side plus ancestors; 0..3, default 1 with find. */
  context?: number;
  /**
   * DOM only. snapshotId of an earlier read in the same tab. Returns unchanged,
   * a delta of added/changed lines and removed refs, or the full outline with
   * deltaUnavailable.
   */
  since?: string;
}

export interface NormalizedAccessibilityTreeParams extends BridgeParams {
  selector: string | null;
  maxDepth: number;
  maxNodes: number;
  compact: boolean;
  interactiveOnly: boolean;
  source?: 'dom';
  format?: 'tree' | 'outline';
  scope?: 'auto' | 'modal' | 'main' | 'document';
  find?: string;
  context?: number;
  since?: string;
}

export interface DomOutlineNode {
  ref: string;
  frameId?: number;
  role: string;
  name: string;
  depth: number;
  states: string[];
  matched?: boolean;
}

export interface DomOutlineScope {
  requested: 'auto' | 'modal' | 'main' | 'document' | 'selector';
  resolved: 'modal' | 'main' | 'document' | 'selector';
  boundary: 'document' | 'tab';
  frameId?: number;
  selector?: string;
  rootRef?: string;
  scanned: number;
  fallbackReason?:
    | 'modal_missing'
    | 'modal_ambiguous'
    | 'main_missing'
    | 'main_ambiguous'
    | 'scope_scan_limit';
}

export interface DomOutlineCompleteness {
  complete: boolean;
  reasons: Array<
    | 'maxNodes'
    | 'maxDepth'
    | 'scanLimit'
    | 'scopeScanLimit'
    | 'nameLimit'
    | 'deliveryLimit'
    | 'frameUnavailable'
  >;
}

export interface DomOutlineSearch {
  query: string;
  context: number;
  /** Observed matches, not an exact page-wide total when capture is incomplete. */
  matchCount: number;
  returnedMatches: number;
}

/**
 * Why a read with since returned the full outline. navigated: the base belongs
 * to another document or tab. base_truncated: the base or this read hit
 * maxNodes or the scan limit. delta_too_large: the delta would cost more than
 * about 60% of the outline.
 */
export type DomOutlineDeltaUnavailableReason =
  | 'navigated'
  | 'expired'
  | 'evicted'
  | 'scope_changed'
  | 'base_truncated'
  | 'refs_pruned'
  | 'delta_too_large';

export interface DomOutlineDelta {
  /** New lines in document order: outline strings, or nodes when format is tree. */
  added: string[] | DomOutlineNode[];
  /** Lines whose role, name, states, depth, parent or sibling order changed. */
  changed: string[] | DomOutlineNode[];
  /** Refs of lines that are gone. */
  removed: string[];
  /** Child frames whose earlier lines are all gone; their current lines are in added. */
  removedFrames?: number[];
}

export interface DomOutlineResult {
  source: 'dom';
  format: 'tree' | 'outline';
  nodes?: DomOutlineNode[];
  outline?: string;
  /** Lines in the current outline, also when only a delta is returned. */
  count: number;
  /** Number of child frames that answered a tab-wide read. */
  frames?: number;
  incompleteFrames?: number[];
  scanned: number;
  truncated: boolean;
  scope?: DomOutlineScope;
  search?: DomOutlineSearch;
  completeness?: DomOutlineCompleteness;
  /** Pass as since on the next read of this tab. Valid for five minutes, four per tab. */
  snapshotId?: string;
  /** With since: nothing in the outline changed. */
  unchanged?: true;
  /** With since: changes from the base. */
  delta?: DomOutlineDelta;
  /** With since: the full outline is returned instead of a delta. */
  deltaUnavailable?: DomOutlineDeltaUnavailableReason;
}

export interface AccessibilityTreeNode {
  nodeId: string;
  role: string;
  name: string;
  description: string;
  value: string;
  focused: boolean;
  required: boolean;
  checked: 'true' | 'false' | 'mixed' | null;
  disabled: boolean;
  interactive: boolean;
  semanticInteractive: boolean;
  focusable: boolean;
  focusableAndEnabled: boolean;
  ignored: boolean;
  childIds: string[];
}

export interface AccessibilityTreeResult {
  nodes: AccessibilityTreeNode[];
  rootIds: string[];
  count: number;
  total: number;
  rawTotal: number;
  source: 'cdp-accessibility';
  compact: boolean;
  interactiveOnly: boolean;
  truncated: boolean;
  truncation: {
    reason: 'maxNodes' | 'maxDepth' | 'timeBudget';
    reasons: Array<'maxNodes' | 'maxDepth' | 'timeBudget'>;
    maxNodes: number;
    maxDepth: number;
    omitted: number;
    missingChildCount: number;
    partialTopology: true;
  };
  continuationHint: string;
}

export type NetworkSource = 'fetch-xhr' | 'cdp';
export type NetworkCaptureAction = 'read' | 'start' | 'clear' | 'stop';

/** Opt-in response-body buffering for source=cdp capture=start. */
export interface NetworkBodyCaptureParams {
  /** Case-sensitive glob (* and ?) matched against the full request URL.
   * Only matching requests are readable. Strongly recommended. */
  urlPattern?: string;
  /** Per-resource Chrome buffer cap in bytes, 1..5242880; default 5242880. */
  maxResourceBytes?: number;
}

export interface NormalizedNetworkBodyCaptureParams {
  urlPattern: string | null;
  maxResourceBytes: number;
}

export interface NetworkParams {
  clear?: boolean;
  limit?: number;
  urlPattern?: string;
  source?: NetworkSource;
  capture?: NetworkCaptureAction;
  bodies?: NetworkBodyCaptureParams;
}

export interface NormalizedNetworkParams extends BridgeParams {
  clear: boolean;
  limit: number;
  urlPattern: string | null;
  source: NetworkSource;
  capture: NetworkCaptureAction;
  bodies: NormalizedNetworkBodyCaptureParams | null;
}

export interface CdpNetworkEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  status: number;
  mimeType: string;
  protocol: string;
  fromCache: boolean;
  fromDiskCache: boolean;
  fromServiceWorker: boolean;
  fromPrefetchCache: boolean;
  redirect: {
    count: number;
    hops: Array<{ url: string; status: number }>;
    truncated: boolean;
  };
  failureReason: string;
  duration: number;
  timestamp: number;
  /** True when this capture buffers bodies, the request finished and matches
   * bodies.urlPattern. Chrome may still evict the body before a read. */
  bodyAvailable: boolean;
}

export interface NetworkResult {
  entries: Array<CdpNetworkEntry | Record<string, unknown>>;
  count: number;
  total: number;
  filteredTotal: number;
  dropped: number;
  abandoned: number;
  source: NetworkSource;
  provenance: 'page_main_world' | 'chrome_devtools_protocol';
  integrity: 'untrusted' | 'browser_observed';
  capture: NetworkCaptureAction | null;
  armed: boolean;
  armedDuringCapture: boolean;
  captureState: 'armed' | 'stop_failed' | 'stopped' | 'instrumented';
  ownershipHeld: boolean;
  startedAt: number | null;
  inflight: number;
  /** Present only while an armed CDP capture buffers response bodies. */
  bodyCapture?: NormalizedNetworkBodyCaptureParams;
  truncated: boolean;
  truncation: { reason: 'limit' | null; limit: number; omitted: number };
}

export interface CdpPerformanceMetric {
  name: string;
  value: number;
}

export interface PerformanceMeasurement {
  source: 'cdp.Performance.getMetrics';
  kind: 'raw_cdp_counters';
  sampledAt: string;
  timeDomain: 'timeTicks';
  observation: 'browser_maintained_point_sample';
  webVitals: 'not_measured';
}

export interface PerformanceMetricsResult {
  metrics: Record<string, number>;
  measurement: PerformanceMeasurement;
}

export type HarDelivery = 'auto' | 'inline' | 'artifact';
export type HarCaptureState = NetworkResult['captureState'];

export interface HarExportParams {
  limit?: number;
  urlPattern?: string;
  delivery?: HarDelivery;
}

export interface NormalizedHarExportParams extends BridgeParams {
  limit: number;
  urlPattern: string | null;
  delivery: HarDelivery;
}

export interface HarEvidenceEntry extends Record<string, unknown> {
  url: string;
  method: string;
  resourceType: string;
  status: number;
  mimeType: string;
  protocol: string;
  fromCache: boolean;
  fromDiskCache: boolean;
  fromServiceWorker: boolean;
  fromPrefetchCache: boolean;
  failureReason: string;
  redirectURL: string;
  duration: number;
  startedAt: number;
}

export interface HarNameValue extends Record<string, unknown> {
  name: string;
  value: string;
  comment?: string;
}

export interface HarCookie extends HarNameValue {
  path?: string;
  domain?: string;
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
}

export interface HarPostDataParam extends HarNameValue {
  fileName?: string;
  contentType?: string;
}

export interface HarPostData extends Record<string, unknown> {
  mimeType: string;
  params?: HarPostDataParam[];
  text?: string;
  comment?: string;
}

export interface HarRequest extends Record<string, unknown> {
  method: string;
  url: string;
  httpVersion: string;
  cookies: HarCookie[];
  headers: HarNameValue[];
  queryString: HarNameValue[];
  postData?: HarPostData;
  headersSize: number;
  bodySize: number;
  comment?: string;
}

export interface HarContent extends Record<string, unknown> {
  size: number;
  compression?: number;
  mimeType: string;
  text?: string;
  encoding?: string;
  comment?: string;
}

export interface HarResponse extends Record<string, unknown> {
  status: number;
  statusText: string;
  httpVersion: string;
  cookies: HarCookie[];
  headers: HarNameValue[];
  content: HarContent;
  redirectURL: string;
  headersSize: number;
  bodySize: number;
  comment?: string;
}

export interface HarCacheInfo extends Record<string, unknown> {
  expires?: string;
  lastAccess: string;
  eTag: string;
  hitCount: number;
  comment?: string;
}

export interface HarCache extends Record<string, unknown> {
  beforeRequest?: HarCacheInfo;
  afterRequest?: HarCacheInfo;
  comment?: string;
}

export interface HarTimings extends Record<string, unknown> {
  blocked?: number;
  dns?: number;
  connect?: number;
  send: number;
  wait: number;
  receive: number;
  ssl?: number;
  comment?: string;
}

export interface HarPageTimings extends Record<string, unknown> {
  onContentLoad?: number;
  onLoad?: number;
  comment?: string;
}

export interface HarPage extends Record<string, unknown> {
  startedDateTime: string;
  id: string;
  title: string;
  pageTimings: HarPageTimings;
  comment?: string;
}

export interface HarCreator extends Record<string, unknown> {
  name: string;
  version: string;
  comment?: string;
}

export interface HarEntry extends Record<string, unknown> {
  pageref?: string;
  startedDateTime: string;
  time: number;
  request: HarRequest;
  response: HarResponse;
  cache: HarCache;
  timings: HarTimings;
  serverIPAddress?: string;
  connection?: string;
  comment?: string;
}

export interface HarLog extends Record<string, unknown> {
  version: '1.2';
  creator: HarCreator;
  browser?: HarCreator;
  pages?: HarPage[];
  entries: HarEntry[];
  comment?: string;
}

export interface HarDocument extends Record<string, unknown> {
  log: HarLog;
}

export interface HarExportTruncation {
  reason: 'limit' | 'inline_bytes' | null;
  limit: number;
  omitted: number;
  omittedByLimit: number;
  omittedBySize: number;
}

export interface HarExportMetadata {
  format: 'har';
  harVersion: '1.2';
  mimeType: 'application/json';
  byteLength: number;
  entryCount: number;
  totalEntries: number;
  dropped: number;
  abandoned: number;
  inflight: number;
  startedAt: number | null;
  captureState: HarCaptureState;
  truncated: boolean;
  truncation: HarExportTruncation;
}

export type HarExportResult =
  | (HarExportMetadata & { delivery: 'inline'; har: HarDocument })
  | (HarExportMetadata & {
      delivery: 'artifact';
      artifact: ArtifactDescriptor<'har'>;
    });

export interface HarExportEvidence {
  delivery: HarExportResult['delivery'];
  entryCount: number;
  totalEntries: number;
  dropped: number;
  abandoned: number;
  inflight: number;
}

export type NetworkInterceptAction = 'fulfill' | 'continue' | 'block';

export interface NetworkInterceptAddParams {
  urlPattern?: string;
  action?: NetworkInterceptAction;
  statusCode?: number;
  body?: string;
  headers?: Record<string, string>;
}

export interface NormalizedNetworkInterceptAddParams extends BridgeParams {
  urlPattern: string;
  action: NetworkInterceptAction;
  statusCode?: number;
  body?: string;
  headers?: Record<string, string>;
}

export interface PageTextParams {
  textBudget?: number;
  /** Characters to skip, to continue a read whose result was truncated (pass nextOffset). */
  offset?: number;
}

export interface NormalizedPageTextParams extends BridgeParams {
  textBudget: number;
  offset: number;
}

export interface LogTailParams {
  limit?: number;
}

export interface NormalizedLogTailParams extends BridgeParams {
  limit: number;
}

export interface HealthPingParams {
  /** Include build, debugger, capture, baseline, transport, and recovery diagnostics. */
  diagnostics?: boolean;
}

export interface NormalizedHealthPingParams extends BridgeParams {
  diagnostics: boolean;
}

export interface ViewportResizeParams {
  width?: number;
  height?: number;
  deviceScaleFactor?: number;
  reset?: boolean;
}

export interface NormalizedViewportResizeParams extends BridgeParams {
  width: number;
  height: number;
  deviceScaleFactor: number;
  reset: boolean;
}
