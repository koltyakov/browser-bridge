import { createSuccess } from '../../../protocol/src/index.js';
import { requestLifetimes } from './background-request-lifetime.js';
import { renderRecording } from './recording-export.js';
import {
  resolveDataRequestScope,
  type BridgeRequest,
  type DataScopeDependencies,
  type StoreByteArtifact,
} from './background-data-scope.js';

export function createRecordingRequestHandler(
  deps: DataScopeDependencies & {
    recordings: ReturnType<typeof import('./background-recording.js').createRecordingController>;
    journals: Pick<
      ReturnType<typeof import('./recording-journal.js').createJournalTransport>,
      'begin'
    >;
    storeByteArtifact: StoreByteArtifact;
    /** Throws unless the user allows response bodies to be read. */
    assertBodyReadsAllowed: () => void;
  }
) {
  return async (
    request: BridgeRequest
  ): Promise<import('../../../protocol/src/types.js').BridgeResponse> => {
    const { target, owner, assertAccess, assertLastingAccess } = await resolveDataRequestScope(
      request,
      deps
    );
    const p = request.params;
    const id = String(p.sessionId);
    let result;
    switch (request.method) {
      case 'session.start': {
        // Deny before creating a journal or touching the page, like a CDP
        // capture that asks to buffer bodies.
        if (p.bodies === true) deps.assertBodyReadsAllowed();
        const journal = p.durable === true ? await deps.journals.begin(request.id) : undefined;
        await assertAccess();
        result = await deps.recordings.start(
          target.tabId,
          owner,
          {
            activity: p.activity === true,
            network: p.network === true,
            bodies: p.bodies === true,
            messages: p.messages === true,
            visual: p.visual === true,
            durationMs: Number(p.durationMs),
            followTabs: p.followTabs === true,
            durable: p.durable === true,
            replay: p.replay === true,
          },
          assertAccess,
          journal,
          assertLastingAccess
        );
        // start() checked access last. A failure after this point would leave a
        // recording running that the caller has no ID for.
        return createSuccess(request.id, result, { method: request.method });
      }
      case 'session.status':
        result = await deps.recordings.status(target.tabId, owner, id);
        break;
      case 'session.read':
        result = await deps.recordings.read(
          target.tabId,
          owner,
          id,
          Number(p.cursor),
          Number(p.limit),
          Number(p.waitMs),
          (wake) => requestLifetimes.track(request.id, wake)
        );
        break;
      case 'session.stop':
        result = await deps.recordings.stop(target.tabId, owner, id);
        break;
      case 'session.release':
        result = await deps.recordings.release(target.tabId, owner, id);
        break;
      default: {
        const recording = await deps.recordings.exportSession(target.tabId, owner, id);
        await assertAccess();
        const html = p.format === 'html';
        const bytes = new TextEncoder().encode(
          html ? renderRecording(recording) : JSON.stringify(recording)
        );
        const artifact = await deps.storeByteArtifact(request.id, bytes, {
          kind: 'resource',
          mimeType: html ? 'text/html' : 'application/json',
        });
        result = {
          sessionId: id,
          delivery: 'artifact',
          artifact,
          gaps: recording.gaps,
          dropped: recording.dropped,
          journalError: recording.journalError,
          journalId: recording.journalId,
          memoryWindow: recording.memoryWindow,
        };
      }
    }
    await assertAccess();
    return createSuccess(request.id, result, { method: request.method });
  };
}
