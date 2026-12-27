import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';
import { sameWindowGrant } from './background-access.js';
import { normalizeAgentSession } from './background-agent-tabs.js';
import { requestLifetimes } from './background-request-lifetime.js';

export type BridgeRequest = import('../../../protocol/src/types.js').BridgeRequest;
export type DataScopeDependencies = {
  state: Pick<
    import('./background-state.js').ExtensionState,
    'enabledWindow' | 'nativePort' | 'pendingNativePort'
  >;
  disconnectedDataRequests: Set<string>;
  resolveRequestTarget: (
    request: BridgeRequest
  ) => Promise<import('./background-state.js').ResolvedTabTarget>;
  /** Check access without registering an in-flight request or touching the tab's idle clock. */
  resolvePageRequestTarget: (
    request: BridgeRequest,
    options: { peek: true }
  ) => Promise<import('./background-state.js').ResolvedTabTarget>;
};
export type StoreByteArtifact = <K extends import('../../../protocol/src/types.js').ArtifactKind>(
  requestId: string,
  bytes: Uint8Array,
  options: { kind: K; mimeType: string }
) => Promise<import('../../../protocol/src/types.js').ArtifactDescriptor<K>>;

/** Capture transport and window ownership before the first asynchronous lookup. */
export async function resolveDataRequestScope(request: BridgeRequest, deps: DataScopeDependencies) {
  const access = deps.state.enabledWindow ? { ...deps.state.enabledWindow } : null;
  const port = deps.state.nativePort ?? deps.state.pendingNativePort;
  const transportOwner = request.meta?.transport_owner;
  const assertActive = requestLifetimes.guard(request.id);
  const lastingMeta = { ...request.meta };
  delete lastingMeta.deadline_ms;
  if (typeof transportOwner !== 'string' || !transportOwner) {
    throw new BridgeError(
      ERROR_CODES.ACCESS_DENIED,
      'Data operations require a current daemon connection identity.'
    );
  }
  const scopeChanged = () =>
    new BridgeError(ERROR_CODES.ACCESS_DENIED, 'Data operation access or transport changed.');
  const assertGrant = () => {
    if (
      !sameWindowGrant(access, deps.state.enabledWindow) ||
      port !== (deps.state.nativePort ?? deps.state.pendingNativePort)
    )
      throw scopeChanged();
  };
  const assertScope = () => {
    assertActive();
    assertGrant();
    if (deps.disconnectedDataRequests.has(request.id)) throw scopeChanged();
  };
  assertScope();
  const target = await deps.resolveRequestTarget(request);
  assertScope();
  const assertAccess = async () => {
    assertScope();
    await deps.resolveRequestTarget({ ...request, tab_id: target.tabId });
    assertScope();
  };
  /** The same access checks for work that outlives this request, such as a
   * recording. The request's deadline and cancellation do not end that work,
   * and its checks must not move the agent's working tab. */
  const assertLastingAccess = async () => {
    assertGrant();
    await deps.resolvePageRequestTarget(
      { ...request, id: `${request.id}:lasting`, tab_id: target.tabId, meta: lastingMeta },
      { peek: true }
    );
    assertGrant();
  };
  const owner = `${transportOwner}:${normalizeAgentSession(request.meta?.agent_session)}`;
  return {
    target,
    access,
    transportOwner,
    owner,
    assertScope,
    assertAccess,
    assertLastingAccess,
  };
}
