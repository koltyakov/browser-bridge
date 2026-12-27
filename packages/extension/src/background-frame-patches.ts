import { BridgeError, ERROR_CODES } from '../../../protocol/src/index.js';
import {
  isDocumentUnloadedError,
  isMissingContentScriptReceiverError,
} from './background-content-script.js';

type PatchFrames = {
  /** Frames that hold patches, including ones applied before a worker restart. */
  listPatchFrames?: (tabId: number) => Promise<Array<{ frameId: number }>>;
  sendFrameMessage: (
    tabId: number,
    frameId: number,
    message: Record<string, unknown>,
    timeoutMs: number
  ) => Promise<unknown>;
};

/** The request a frame call belongs to. Child calls share its ID and deadline,
so canceling the request also cancels them. */
export type PatchFrameCall = {
  frames: PatchFrames;
  tabId: number;
  timeoutMs: number;
  requestId: string;
  deadlineMs?: unknown;
  /** Throws once the request was canceled, expired, or lost access. */
  assertActive: () => void;
};

type PatchMethod = 'patch.list' | 'patch.commit_session_baseline';
type FrameReply = { frameId: number; result: unknown } | { frameId: number; error: unknown };

/** A content script answers a failed command with an `error` reply. */
function replyError(result: unknown): unknown {
  return result && typeof result === 'object' && 'error' in result && result.error
    ? result.error
    : null;
}

/** The frame's document is gone, and its patches went with it. */
function isGone(error: unknown): boolean {
  if (error instanceof BridgeError) {
    const details = error.details as { reason?: unknown } | null;
    return details?.reason === 'document_unloaded';
  }
  return isMissingContentScriptReceiverError(error) || isDocumentUnloadedError(error);
}

async function askFrame(
  call: PatchFrameCall,
  frameId: number,
  method: PatchMethod
): Promise<unknown> {
  call.assertActive();
  const result = await call.frames.sendFrameMessage(
    call.tabId,
    frameId,
    {
      type: 'bridge.execute',
      requestId: call.requestId,
      deadlineMs: call.deadlineMs,
      method,
      params: {},
    },
    call.timeoutMs
  );
  const error = replyError(result);
  if (error) throw error;
  return result;
}

/** Ask every child frame that holds patches and wait for all of them, so no
frame is still working when the caller hears about another one's failure. */
async function askPatchFrames(
  call: PatchFrameCall,
  method: PatchMethod,
  frames: Array<{ frameId: number }>
): Promise<FrameReply[]> {
  call.assertActive();
  const replies = await Promise.all(
    frames
      .filter(({ frameId }) => frameId !== 0)
      .map(async ({ frameId }): Promise<FrameReply | null> => {
        try {
          return { frameId, result: await askFrame(call, frameId, method) };
        } catch (error) {
          return isGone(error) ? null : { frameId, error };
        }
      })
  );
  return replies.filter((reply) => reply !== null);
}

/** Patches of every child frame. A frame that does not answer fails the whole
read, because leaving out active patches would make the page look restored. */
async function readChildPatches(
  call: PatchFrameCall
): Promise<Array<{ frameId: number; patches: Array<Record<string, unknown>> }>> {
  const frames = (await call.frames.listPatchFrames?.(call.tabId)) ?? [];
  const replies = await askPatchFrames(call, 'patch.list', frames);
  call.assertActive();
  return replies.map((reply) => {
    if ('error' in reply) throw reply.error;
    return { frameId: reply.frameId, patches: Array.isArray(reply.result) ? reply.result : [] };
  });
}

/** Active patches of the whole tab. Child entries carry their `frameId`. */
export async function listTabPatches(topPatches: unknown, call: PatchFrameCall): Promise<unknown> {
  if (!Array.isArray(topPatches)) return topPatches;
  const children = await readChildPatches(call);
  return [
    ...topPatches,
    ...children.flatMap(({ frameId, patches }) => patches.map((patch) => ({ ...patch, frameId }))),
  ];
}

/** The child frame holding a patch, or the top frame when none does. */
export async function findPatchFrame(patchId: unknown, call: PatchFrameCall): Promise<number> {
  const holds = (patches: unknown) =>
    Array.isArray(patches) && patches.some((patch) => patch.patchId === patchId);
  // The top frame wins when both documents use the same patch ID. Asking it
  // first also keeps a hung child frame from blocking a rollback there.
  if (holds(await askFrame(call, 0, 'patch.list'))) return 0;
  const owner = (await readChildPatches(call)).find(({ patches }) => holds(patches));
  return owner?.frameId ?? 0;
}

/** Discover the frames before discarding any document's rollback history. */
export async function commitTabPatches(
  call: PatchFrameCall,
  commitTop: () => Promise<unknown>
): Promise<unknown> {
  const frames = (await call.frames.listPatchFrames?.(call.tabId)) ?? [];
  call.assertActive();
  const topResult = await commitTop();
  if (replyError(topResult)) return topResult;
  const committed = [0];
  const failed: Array<{ frameId: number; error: unknown }> = [];
  let cause: unknown = null;
  try {
    for (const reply of await askPatchFrames(call, 'patch.commit_session_baseline', frames)) {
      if ('error' in reply) failed.push(reply);
      else committed.push(reply.frameId);
    }
    cause = failed[0]?.error ?? null;
  } catch (error) {
    // The request ended after the top frame dropped its rollback history.
    cause = error;
  }
  if (!cause) return topResult;
  const code = (cause as { code?: unknown }).code;
  const reason = (cause as { message?: unknown }).message ?? cause;
  const known = Object.values(ERROR_CODES) as string[];
  throw new BridgeError(
    // BRIDGE_BUSY promises that nothing was dispatched, but the top frame was.
    typeof code === 'string' && known.includes(code) && code !== ERROR_CODES.BRIDGE_BUSY
      ? (code as BridgeError['code'])
      : ERROR_CODES.INTERNAL_ERROR,
    `Only part of the page kept its patches: ${String(reason)} Read patch.list to see which patches can still be rolled back.`,
    {
      committedFrames: committed,
      ...(failed.length ? { failedFrames: failed.map(({ frameId }) => frameId) } : {}),
      outcomeUncertain: true,
    }
  );
}
