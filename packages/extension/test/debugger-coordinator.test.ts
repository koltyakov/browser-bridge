import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  TabDebuggerCoordinator,
  probeOwnedDebuggerAttachment,
} from '../src/debugger-coordinator.js';

// The coordinator's timers are unreferenced. While a test waits for one of them
// to fire, Node 22 sees an idle event loop and cancels the rest of the file.
// Bounded, so a test that really hangs is still reported.
let keepAlive: ReturnType<typeof setTimeout>;
beforeEach(() => {
  keepAlive = setTimeout(() => {}, 5_000);
});
// Not clearTimeout: tests that mock timers still have it mocked here.
afterEach(() => void keepAlive.unref());

function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

test('worker recovery resets only a proven own attachment before dispatching one task', async () => {
  const events: string[] = [];
  let attaches = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
      if (++attaches === 1) throw new Error('Another debugger is already attached to the tab.');
    },
    ownsAttachment: async () => {
      events.push('prove-own');
      return true;
    },
    detach: async () => {
      events.push('detach');
    },
    initialize: async () => {
      events.push('initialize');
    },
  });
  await coordinator.run(
    7,
    async () => {
      events.push('task');
    },
    { releaseAfterRun: true }
  );
  await nextTick();
  assert.deepEqual(events, [
    'attach',
    'prove-own',
    'detach',
    'attach',
    'initialize',
    'task',
    'detach',
  ]);
});

test('retained attachment recovery works when trusted-only Runtime.getIsolateId is rejected', async () => {
  const events: string[] = [];
  let attached = true;
  const sendCommand = async (
    target: { tabId: number },
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> => {
    assert.deepEqual(target, { tabId: 7 });
    events.push(method);
    if (method === 'Runtime.getIsolateId')
      throw new Error('Runtime.getIsolateId is not allowed for untrusted clients');
    assert(attached, 'Commands require a proven own attachment');
    if (method === 'Page.getFrameTree') {
      assert.deepEqual(params, {});
      return { frameTree: { frame: { id: 'fixture-frame' } } };
    }
    assert.equal(method, 'Input.dispatchMouseEvent');
    return {};
  };
  // Match the observed Chrome restriction independently of the recovery probe.
  await assert.rejects(sendCommand({ tabId: 7 }, 'Runtime.getIsolateId', {}), /untrusted clients/);
  events.length = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
      if (attached) throw new Error('Another debugger is already attached');
      attached = true;
    },
    ownsAttachment: (target) => probeOwnedDebuggerAttachment(target, sendCommand),
    detach: async () => {
      events.push('detach');
      attached = false;
    },
    initialize: async () => {
      events.push('initialize');
    },
  });
  await coordinator.run(
    7,
    (target) => sendCommand(target, 'Input.dispatchMouseEvent', { type: 'mousePressed' }),
    { releaseAfterRun: true }
  );
  await nextTick();
  assert.deepEqual(events, [
    'attach',
    'Page.getFrameTree',
    'detach',
    'attach',
    'initialize',
    'Input.dispatchMouseEvent',
    'detach',
  ]);
  assert.equal(attached, false);
});

test('a normally detached attachment is reacquired without probing, resetting, or replaying input', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    initialize: async () => {
      events.push('initialize');
    },
    ownsAttachment: (target) =>
      probeOwnedDebuggerAttachment(target, async () => {
        assert.fail('Fresh attachments must not need an ownership proof');
      }),
  });
  await coordinator.run(
    7,
    async () => {
      events.push('input');
    },
    { releaseAfterRun: true }
  );
  await nextTick();
  assert.deepEqual(events, ['attach', 'initialize', 'input', 'detach']);
});

test('a rejected Page ownership proof preserves the original conflict and never detaches or dispatches', async () => {
  for (const message of [
    'Debugger is not attached to this extension',
    'Page.getFrameTree unavailable',
  ]) {
    const conflict = new Error('Another debugger is already attached');
    const commands: string[] = [];
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {
        commands.push('attach');
        throw conflict;
      },
      ownsAttachment: (target) =>
        probeOwnedDebuggerAttachment(target, async (_target, method) => {
          commands.push(method);
          throw new Error(message);
        }),
      detach: async () => {
        commands.push('detach');
      },
    });
    await assert.rejects(
      coordinator.run(7, async () => {
        commands.push('input');
      }),
      (error: unknown) => error === conflict
    );
    assert.deepEqual(commands, ['attach', 'Page.getFrameTree']);
    assert.equal(coordinator.attachedTabs.size, 0);
  }
});

test('loss of ownership during reset never reattaches or dispatches input', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
      throw new Error('Another debugger is already attached');
    },
    ownsAttachment: (target) =>
      probeOwnedDebuggerAttachment(target, async (_target, method) => {
        events.push(method);
        return {};
      }),
    detach: async () => {
      events.push('detach');
      throw new Error('Debugger is not attached to this extension');
    },
  });
  await assert.rejects(
    coordinator.run(7, async () => {
      events.push('input');
    }),
    /not attached to this extension/
  );
  assert.deepEqual(events, ['attach', 'Page.getFrameTree', 'detach']);
});

test('worker recovery never detaches a foreign or unprovable attachment', async () => {
  for (const fails of [false, true]) {
    const events: string[] = [];
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {
        events.push('attach');
        throw new Error('Another debugger is already attached');
      },
      ownsAttachment: async () => {
        events.push('prove-own');
        if (fails) throw new Error('Debugger is not attached to this extension');
        return false;
      },
      detach: async () => {
        events.push('detach');
      },
    });
    await assert.rejects(
      coordinator.run(7, async () => {
        events.push('task');
      }),
      /Another debugger/
    );
    assert.deepEqual(events, ['attach', 'prove-own']);
    assert.equal(coordinator.attachedTabs.size, 0);
  }
});

test('cancellation during attachment ownership proof prevents reset and input dispatch', async () => {
  let resolveProof: (value: boolean) => void = () => {};
  const proof = new Promise<boolean>((resolve) => {
    resolveProof = resolve;
  });
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
      throw new Error('Another debugger is already attached');
    },
    ownsAttachment: async () => {
      events.push('proof');
      return proof;
    },
    detach: async () => {
      events.push('detach');
    },
  });
  const pending = coordinator.run(7, async () => {
    events.push('task');
  });
  const rejected = assert.rejects(pending, /cancel/i);
  await nextTick();
  const discarded = coordinator.discard(7);
  resolveProof(true);
  await rejected;
  await discarded;
  assert.deepEqual(events, ['attach', 'proof']);
});

test('TabDebuggerCoordinator serializes debugger work for the same tab', async () => {
  const events: string[] = [];
  let releaseFirstTask: (value?: void | PromiseLike<void>) => void = () => {};
  const coordinator = new TabDebuggerCoordinator({
    attach: async (target) => {
      events.push(`attach:${target.tabId}`);
    },
    detach: async (target) => {
      events.push(`detach:${target.tabId}`);
    },
    burstIdleMs: 0,
  });

  const first = coordinator.run(7, async () => {
    events.push('task:first:start');
    await new Promise<void>((resolve) => {
      releaseFirstTask = resolve;
    });
    events.push('task:first:end');
    return 'first';
  });

  await nextTick();

  const second = coordinator.run(7, async () => {
    events.push('task:second');
    return 'second';
  });

  await nextTick();
  assert.deepEqual(events, ['attach:7', 'task:first:start']);

  releaseFirstTask();

  assert.equal(await first, 'first');
  assert.equal(await second, 'second');
  await nextTick();
  assert.deepEqual(events, [
    'attach:7',
    'task:first:start',
    'task:first:end',
    'task:second',
    'detach:7',
  ]);
});

test('TabDebuggerCoordinator allows different tabs to proceed independently', async () => {
  let firstRunning = false;
  let secondRunning = false;
  let releaseFirstTask: (value?: void | PromiseLike<void>) => void = () => {};
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => {},
  });

  const first = coordinator.run(7, async () => {
    firstRunning = true;
    await new Promise<void>((resolve) => {
      releaseFirstTask = resolve;
    });
  });

  const second = coordinator.run(8, async () => {
    secondRunning = true;
    return 'second';
  });

  await nextTick();
  assert.equal(firstRunning, true);
  assert.equal(secondRunning, true);

  releaseFirstTask();
  await first;
  assert.equal(await second, 'second');
});

test('TabDebuggerCoordinator releases the queue after task failures', async () => {
  let attachCount = 0;
  let detachCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {
      detachCount += 1;
    },
    burstIdleMs: 0,
  });

  await assert.rejects(
    coordinator.run(7, async () => {
      throw new Error('boom');
    }),
    /boom/
  );
  await nextTick();

  const result = await coordinator.run(7, async () => 'recovered');
  assert.equal(result, 'recovered');
  await nextTick();
  assert.equal(attachCount, 2);
  assert.equal(detachCount, 2);
});

test('TabDebuggerCoordinator can fail detached mutations without replaying them', async () => {
  let attachCount = 0;
  let taskCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {},
    burstIdleMs: 0,
  });

  await assert.rejects(
    coordinator.run(
      7,
      async () => {
        taskCount += 1;
        throw new Error('Debugger is not attached');
      },
      { retryDetached: false }
    ),
    { code: 'REQUEST_CANCELED', details: { stage: 'debugger', outcomeUncertain: true } }
  );
  assert.equal(attachCount, 1);
  assert.equal(taskCount, 1);

  assert.equal(await coordinator.run(7, async () => 'next'), 'next');
  assert.equal(attachCount, 2);
});

test('TabDebuggerCoordinator handles observed dialogs outside a blocked debugger turn', async () => {
  for (const action of ['accept', 'dismiss']) {
    let resolveInput: (value?: void | PromiseLike<void>) => void = () => {};
    let signalInputStarted: (value?: void | PromiseLike<void>) => void = () => {};
    const inputStarted = new Promise<void>((resolve) => {
      signalInputStarted = resolve;
    });
    let inputResolved = false;
    let dialogCommandCount = 0;
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {},
      detach: async () => {},
      burstIdleMs: 10_000,
    });
    const sendCommand = async (method: string, params: Record<string, unknown>) => {
      if (method === 'Input.dispatchMouseEvent') {
        signalInputStarted();
        await new Promise<void>((resolve) => {
          resolveInput = resolve;
        });
        inputResolved = true;
        return;
      }
      assert.equal(method, 'Page.handleJavaScriptDialog');
      assert.deepEqual(params, { accept: action === 'accept' });
      dialogCommandCount += 1;
      coordinator.handleEvent(7, 'Page.javascriptDialogClosed', {});
      resolveInput();
    };

    const pendingInput = coordinator.run(7, async () =>
      sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased' })
    );
    await inputStarted;
    coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
      type: action === 'accept' ? 'confirm' : 'alert',
      message: 'blocked input',
    });

    const inspected = await coordinator.runForDialog(7, async () => coordinator.getDialog(7));
    assert.equal(inspected?.message, 'blocked input');
    assert.equal(inputResolved, false);

    await coordinator.runForDialog(7, async () =>
      sendCommand('Page.handleJavaScriptDialog', { accept: action === 'accept' })
    );

    await pendingInput;
    assert.equal(inputResolved, true);
    assert.equal(dialogCommandCount, 1, `${action} should dispatch once`);
    await coordinator.discard(7);
  }
});

test('TabDebuggerCoordinator observes a dialog that opens after lane selection', async () => {
  let releaseFirstTask: (value?: void | PromiseLike<void>) => void = () => {};
  let signalDialogWaitStarted: (value?: void | PromiseLike<void>) => void = () => {};
  const dialogWaitStarted = new Promise<void>((resolve) => {
    signalDialogWaitStarted = resolve;
  });
  let initializeCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    initialize: async () => {
      initializeCount += 1;
    },
    detach: async () => {},
    burstIdleMs: 10_000,
  });

  const first = coordinator.run(7, async () => {
    await new Promise<void>((resolve) => {
      releaseFirstTask = resolve;
    });
  });
  await nextTick();

  const dialogTask = coordinator.runForDialog(7, async () => {
    signalDialogWaitStarted();
    return coordinator.waitForDialog(7, 1_000);
  });
  await dialogWaitStarted;
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: 'opened after decision',
  });
  assert.equal((await dialogTask)?.message, 'opened after decision');

  releaseFirstTask();
  await first;
  assert.equal(initializeCount, 1);
  await coordinator.discard(7);

  const freshEvents: string[] = [];
  const fresh = new TabDebuggerCoordinator({
    attach: async () => {
      freshEvents.push('attach');
    },
    initialize: async () => {
      freshEvents.push('Page.enable');
    },
    detach: async () => {},
    burstIdleMs: 10_000,
  });
  await fresh.runForDialog(8, async () => {
    freshEvents.push('dialog-task');
  });
  assert.deepEqual(freshEvents, ['attach', 'Page.enable', 'dialog-task']);
  await fresh.discard(8);
});

test('TabDebuggerCoordinator dialog ownership orders release without leaking holds', async () => {
  let releaseDialog: (value?: void | PromiseLike<void>) => void = () => {};
  let signalDialogStarted: (value?: void | PromiseLike<void>) => void = () => {};
  const dialogStarted = new Promise<void>((resolve) => {
    signalDialogStarted = resolve;
  });
  let attachCount = 0;
  let detachCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {
      detachCount += 1;
    },
    burstIdleMs: 10_000,
  });

  await coordinator.acquire(7);
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: 'held dialog',
  });
  const dialog = coordinator.runForDialog(7, async () => {
    signalDialogStarted();
    await new Promise<void>((resolve) => {
      releaseDialog = resolve;
    });
  });
  await dialogStarted;

  const release = coordinator.release(7);
  await nextTick();
  assert.equal(detachCount, 0);
  assert.equal(coordinator.holdsByTab.get(7), 1);
  assert.equal(coordinator.dialogOwnersByTab.has(7), true);

  releaseDialog();
  await Promise.all([dialog, release]);
  assert.equal(attachCount, 1);
  assert.equal(detachCount, 1);
  assert.equal(coordinator.holdsByTab.has(7), false);
  assert.equal(coordinator.dialogOwnersByTab.has(7), false);
  assert.equal(coordinator.inFlightTasksByTab.has(7), false);
});

test('TabDebuggerCoordinator dialog ownership blocks new work and burst detach', async () => {
  let releaseDialog: (value?: void | PromiseLike<void>) => void = () => {};
  let signalDialogStarted: (value?: void | PromiseLike<void>) => void = () => {};
  const dialogStarted = new Promise<void>((resolve) => {
    signalDialogStarted = resolve;
  });
  let attachCount = 0;
  let detachCount = 0;
  let normalTaskRan = false;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {
      detachCount += 1;
    },
    burstIdleMs: 10,
  });

  await coordinator.run(7, async () => {});
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: 'burst dialog',
  });
  const dialog = coordinator.runForDialog(7, async () => {
    signalDialogStarted();
    await new Promise<void>((resolve) => {
      releaseDialog = resolve;
    });
  });
  await dialogStarted;
  const normal = coordinator.run(7, async () => {
    normalTaskRan = true;
  });

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(normalTaskRan, false);
  assert.equal(detachCount, 0);

  releaseDialog();
  await Promise.all([dialog, normal]);
  assert.equal(normalTaskRan, true);
  assert.equal(attachCount, 1);
  assert.equal(coordinator.dialogOwnersByTab.has(7), false);
  coordinator.handleEvent(7, 'Page.javascriptDialogClosed', {});
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(detachCount, 1);
});

test('TabDebuggerCoordinator keeps stale multi-command work out of a fresh session', async () => {
  let releaseFirstCommand: (value?: void | PromiseLike<void>) => void = () => {};
  let signalClickStarted: (value?: void | PromiseLike<void>) => void = () => {};
  const clickStarted = new Promise<void>((resolve) => {
    signalClickStarted = resolve;
  });
  const events: string[] = [];
  let detachCount = 0;
  let attachCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {
      detachCount += 1;
      events.push('detach');
    },
    burstIdleMs: 10_000,
  });
  const click = coordinator.run(7, async () => {
    events.push('old:first');
    signalClickStarted();
    await new Promise<void>((resolve) => {
      releaseFirstCommand = resolve;
    });
    events.push('old:second');
  });
  await clickStarted;
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: 'blocked cleanup',
  });

  await coordinator.discard(7);
  events.push('attempted:fresh');
  await assert.rejects(
    coordinator.run(7, async () => events.push('fresh')),
    /access was cleared/
  );
  assert.equal(attachCount, 1);

  releaseFirstCommand();
  await assert.rejects(click, /access was cleared/);
  await coordinator.run(7, async () => events.push('fresh'));
  assert.deepEqual(events, ['old:first', 'detach', 'attempted:fresh', 'old:second', 'fresh']);
  assert.equal(attachCount, 2);
  assert.equal(detachCount, 1);
  assert.equal(coordinator.getDialog(7), null);
  assert.equal(coordinator.holdsByTab.has(7), false);
  assert.equal(coordinator.dialogOwnersByTab.has(7), false);
  assert.equal(coordinator.inFlightTasksByTab.has(7), false);
  await coordinator.discard(7);
});

test('TabDebuggerCoordinator cancels queued work after cleanup without reattaching', async () => {
  let releaseFirst: (value?: void | PromiseLike<void>) => void = () => {};
  let signalFirstStarted: (value?: void | PromiseLike<void>) => void = () => {};
  const firstStarted = new Promise<void>((resolve) => {
    signalFirstStarted = resolve;
  });
  let attachCount = 0;
  let queuedTaskCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCount += 1;
    },
    detach: async () => {},
    burstIdleMs: 10_000,
  });
  const first = coordinator.run(7, async () => {
    signalFirstStarted();
    await new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
  });
  await firstStarted;
  const queued = coordinator.run(7, async () => {
    queuedTaskCount += 1;
  });

  await coordinator.discard(7);
  releaseFirst();
  const settled = await Promise.allSettled([first, queued]);
  assert.deepEqual(
    settled.map((result) => result.status),
    ['rejected', 'rejected']
  );
  for (const result of settled) {
    if (result.status === 'rejected') assert.match(String(result.reason), /access was cleared/);
  }
  assert.equal(attachCount, 1);
  assert.equal(queuedTaskCount, 0);
  assert.equal(coordinator.holdsByTab.has(7), false);
  assert.equal(coordinator.dialogOwnersByTab.has(7), false);
});

test('TabDebuggerCoordinator does not replay an out-of-band dialog action after detach', async () => {
  let releaseFirstTask: (value?: void | PromiseLike<void>) => void = () => {};
  let actionCount = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => {},
    burstIdleMs: 10_000,
  });

  const first = coordinator.run(7, async () => {
    await new Promise<void>((resolve) => {
      releaseFirstTask = resolve;
    });
  });
  await nextTick();
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', {
    type: 'alert',
    message: 'detach race',
  });

  first.catch(() => {});
  await assert.rejects(
    coordinator.runForDialog(
      7,
      async () => {
        actionCount += 1;
        throw new Error('Debugger is not attached');
      },
      { retryDetached: false }
    ),
    /not attached/
  );
  assert.equal(actionCount, 1);
  assert.equal(coordinator.getDialog(7), null);
  assert.deepEqual(coordinator.getDialogStatus(7), { status: 'unknown', observable: false });

  // The normal task lost its session as well.
  releaseFirstTask();
  await assert.rejects(first, { code: 'REQUEST_CANCELED' });
});

test('TabDebuggerCoordinator exposes bounded conflict and detach categories without raw errors', async () => {
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      throw new Error('Another debugger is already attached at https://private.example/secret');
    },
    detach: async () => {},
  });

  await assert.rejects(
    coordinator.run(7, async () => 'unreachable'),
    /Another debugger/u
  );
  assert.deepEqual(coordinator.getDiagnostics(), {
    status: 'idle',
    attachedTabCount: 0,
    heldTabCount: 0,
    pendingTabCount: 0,
    recentReason: 'debugger_conflict',
  });
  coordinator.handleDetach(7, 'replaced_with_devtools');
  assert.equal(coordinator.getDiagnostics().recentReason, 'debugger_replaced');
  assert.doesNotMatch(JSON.stringify(coordinator.getDiagnostics()), /private\.example|secret/u);
});

test('TabDebuggerCoordinator records reattach before and separately from request replay', async () => {
  const outcomes: Array<'success' | 'failure'> = [];
  let taskCalls = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => {},
    recordReattach: (outcome) => outcomes.push(outcome),
  });

  await coordinator
    .run(
      7,
      async () => {
        taskCalls += 1;
        if (taskCalls === 1) throw new Error('Debugger is not attached');
        throw new Error('Replay request failed');
      },
      { retryDetached: true }
    )
    .catch(() => {});

  assert.deepEqual(outcomes, ['success']);
  assert.equal(taskCalls, 2);
});

test('TabDebuggerCoordinator records a failed reattach without replaying', async () => {
  const outcomes: Array<'success' | 'failure'> = [];
  let attachCalls = 0;
  let taskCalls = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCalls += 1;
      if (attachCalls === 2) throw new Error('Another debugger is attached');
    },
    detach: async () => {},
    recordReattach: (outcome) => outcomes.push(outcome),
  });

  await assert.rejects(
    coordinator.run(
      7,
      async () => {
        taskCalls += 1;
        throw new Error('Debugger is not attached');
      },
      { retryDetached: true }
    ),
    /Another debugger/u
  );
  assert.deepEqual(outcomes, ['failure']);
  assert.equal(taskCalls, 1);
});

test('TabDebuggerCoordinator does not replay detached work unless explicitly opted in', async () => {
  let taskCalls = 0;
  let attachCalls = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attachCalls += 1;
    },
    detach: async () => {},
  });

  await assert.rejects(
    coordinator.run(7, async () => {
      taskCalls += 1;
      throw new Error('Debugger is not attached');
    }),
    /not attached/u
  );
  assert.equal(taskCalls, 1);
  assert.equal(attachCalls, 1);
});

test('a lane task that never settles times out, discards the session, and frees the lane', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: string[] = [];
  const discarded: number[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    onSessionDiscarded: (tabId) => discarded.push(tabId),
  });
  const timedOut = assert.rejects(
    coordinator.run(9, () => new Promise<never>(() => {}), { timeoutMs: 20 }),
    (error: { code?: string; details?: { sessionDiscarded?: boolean } }) =>
      error.code === 'TIMEOUT' && error.details?.sessionDiscarded === true
  );
  // Let attachment and task dispatch finish before advancing the lane timer.
  await new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.tick(19);
  assert.deepEqual(discarded, []);
  assert.equal(coordinator.pendingByTab.has(9), true);
  t.mock.timers.tick(1);
  await timedOut;
  assert.deepEqual(discarded, [9], 'owners reconciled after the bridge detached');
  assert.equal(coordinator.attachedTabs.has(9), false);
  const value = await coordinator.run(9, async () => 'next', { releaseAfterRun: true });
  assert.equal(value, 'next', 'later work on the tab runs on a fresh session');
  assert.deepEqual(events.slice(0, 3), ['attach', 'detach', 'attach']);
});

test('a lane timeout discards its session within its turn and keeps a queued request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    onSessionDiscarded: () => events.push('discarded'),
  });
  let stale: { tabId: number } | null = null;
  const timedOut = assert.rejects(
    coordinator.run(
      9,
      (target) => {
        stale = target;
        return new Promise<never>(() => {});
      },
      { timeoutMs: 20 }
    ),
    { code: 'TIMEOUT' }
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  // Queued while the first request hangs; it must run on a fresh session.
  const queued = coordinator.run(9, async (target) => {
    events.push('queued');
    return coordinator.untilDetached(target, async () => 'fresh');
  });
  t.mock.timers.tick(20);
  await timedOut;
  assert.equal(await queued, 'fresh');
  assert.deepEqual(events, ['attach', 'detach', 'discarded', 'attach', 'queued']);
  assert(stale);
  await assert.rejects(
    coordinator.untilDetached(stale, async () => {}),
    { code: 'REQUEST_CANCELED' },
    'a late continuation of the timed-out task cannot reach the fresh session'
  );
});

test('abandoning a task ends every command of its session and keeps the task error', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    onSessionDiscarded: () => events.push('discarded'),
  });
  let abandonedCommand: Promise<unknown> | null = null;
  // A command of another owner on the same tab, such as network capture. Its
  // reply is lost with the session.
  const other = assert.rejects(
    coordinator.untilDetached({ tabId: 9 }, () => new Promise<never>(() => {})),
    { code: 'REQUEST_CANCELED' }
  );
  const abandoned = assert.rejects(
    coordinator.run(9, async (target) => {
      abandonedCommand = coordinator.untilDetached(target, () => new Promise<never>(() => {}));
      abandonedCommand.catch(() => {});
      coordinator.abandon(target);
      throw new Error('caller stopped waiting');
    }),
    /caller stopped waiting/
  );
  const queued = coordinator.run(9, async () => {
    events.push('queued');
    return 'fresh';
  });
  await abandoned;
  assert.equal(await queued, 'fresh');
  assert.deepEqual(events, ['attach', 'detach', 'discarded', 'attach', 'queued']);
  assert(abandonedCommand);
  await assert.rejects(abandonedCommand, { code: 'REQUEST_CANCELED' });
  await other;
});

test(
  'Chrome detach releases a hung mutation and cancels queued retries without undoing user cancellation',
  { timeout: 2000 },
  async () => {
    const attaches: number[] = [];
    const coordinator = new TabDebuggerCoordinator({
      attach: async ({ tabId }) => {
        attaches.push(tabId);
      },
      detach: async () => {
        assert.fail('Chrome already detached');
      },
    });
    let calls = 0;
    let resume!: () => void;
    const delayed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let staleRelease = false;
    const canceled = {
      code: 'REQUEST_CANCELED',
      details: { outcomeUncertain: true, stage: 'debugger' },
    };
    const mutation = assert.rejects(
      coordinator.runGuarded(9, async (target) => {
        calls++;
        await delayed;
        await coordinator.untilDetached(target, async () => {
          staleRelease = true;
        });
      }),
      canceled
    );
    await nextTick();
    const queued = assert.rejects(
      coordinator.run(
        9,
        async () => {
          calls++;
        },
        { retryDetached: true }
      ),
      canceled
    );
    coordinator.handleDetach(9, 'canceled_by_user');
    await Promise.all([mutation, queued]);
    assert.deepEqual(attaches, [9]);
    assert.equal(calls, 1);
    assert.equal(coordinator.pendingByTab.has(9), false);
    assert.equal(await coordinator.run(9, async () => 'fresh request'), 'fresh request');
    resume();
    await nextTick();
    assert.equal(staleRelease, false);
  }
);

test(
  'detach interrupts pending commands on the normal and dialog lanes of only that tab',
  { timeout: 2000 },
  async () => {
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {},
      detach: async () => {},
    });
    const hung = () => new Promise<never>(() => {});
    const canceled = { code: 'REQUEST_CANCELED' };
    const normal = assert.rejects(coordinator.run(7, hung, { retryDetached: true }), canceled);
    let finish!: () => void;
    const other = coordinator.run(
      8,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    await nextTick();
    const dialog = assert.rejects(coordinator.runForDialog(7, hung), canceled);
    await nextTick();
    coordinator.handleDetach(7, 'target_closed');
    await Promise.all([normal, dialog]);
    assert.equal(coordinator.pendingDialogsByTab.has(7), false);
    assert.equal(coordinator.pendingByTab.has(8), true);
    finish();
    await other;
  }
);

test('canceled debugger work reports REQUEST_CANCELED', async () => {
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => {},
  });
  let release: () => void = () => {};
  const running = coordinator.run(
    4,
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );
  await nextTick();
  await coordinator.discard(4);
  release();
  await assert.rejects(running, (error: { code?: string }) => error.code === 'REQUEST_CANCELED');
});

test('a released session lingers so a following one-shot read reuses it', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      events.push('attach');
    },
    detach: async () => {
      events.push('detach');
    },
    releaseLingerMs: 40,
  });
  await coordinator.run(5, async () => 'first', { releaseAfterRun: true });
  await coordinator.run(5, async () => 'second', { releaseAfterRun: true });
  assert.deepEqual(events, ['attach'], 'the second read reused the session');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(events, ['attach', 'detach'], 'the session detached after the linger');
});

test('a debugger session that never initializes frees the tab for the next request', async () => {
  const events: string[] = [];
  let initializations = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => void events.push('attach'),
    detach: async () => void events.push('detach'),
    initialize: () => {
      initializations += 1;
      return initializations === 1 ? new Promise<void>(() => {}) : Promise.resolve();
    },
    initializeTimeoutMs: 20,
  });
  let ran = 0;
  const task = async () => void (ran += 1);
  await assert.rejects(coordinator.run(7, task, { releaseAfterRun: true }), (error: unknown) => {
    const { code, details } = error as { code: string; details: Record<string, unknown> };
    assert.equal(code, 'TIMEOUT');
    assert.equal(details.stage, 'debugger_initialize');
    assert.equal(details.sessionDiscarded, true);
    // Earlier steps of the same request may have acted on the page already.
    assert.equal('dispatched' in details, false);
    return true;
  });
  assert.equal(ran, 0);
  await coordinator.run(7, task, { releaseAfterRun: true });
  await nextTick();
  assert.equal(ran, 1);
  assert.deepEqual(events, ['attach', 'detach', 'attach', 'detach']);
});

test('a hold that never starts or never cleans up does not block the tab', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => void events.push('attach'),
    detach: async () => void events.push('detach'),
    initialize: async () => {},
    laneTimeoutMs: 20,
  });
  await assert.rejects(coordinator.acquire(7, never), /did not finish/);
  assert.equal(await coordinator.run(7, async () => 'after acquire'), 'after acquire');

  await coordinator.acquire(8, async () => {});
  await assert.rejects(coordinator.release(8, never), /did not finish/);
  assert.equal(await coordinator.run(8, async () => 'after release'), 'after release');
});

const never = () => new Promise<never>(() => {});

test('a session that Chrome never opens frees the tab, and a late answer is closed', async () => {
  const events: string[] = [];
  let answer!: () => void;
  let attaches = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: () => {
      events.push('attach');
      attaches += 1;
      return attaches === 1
        ? new Promise<void>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve();
    },
    detach: async () => void events.push('detach'),
    onSessionDiscarded: () => assert.fail('no owner ever had this session'),
    initializeTimeoutMs: 20,
  });
  await assert.rejects(
    coordinator.run(7, async () => assert.fail('no session')),
    (error: { code?: string; details?: Record<string, unknown> }) =>
      error.code === 'TIMEOUT' &&
      error.details?.stage === 'debugger_attach' &&
      !('sessionDiscarded' in error.details)
  );
  assert.equal(coordinator.pendingByTab.has(7), false);
  assert.equal(coordinator.attachingByTab.has(7), false);
  answer();
  await nextTick();
  assert.deepEqual(events, ['attach', 'detach']);

  assert.equal(await coordinator.run(7, async () => 'next'), 'next');
  assert.deepEqual(events, ['attach', 'detach', 'attach']);
});

test('a late answer to an abandoned attach leaves the replacement session alone', async () => {
  let answer!: () => void;
  let attaches = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: () => {
      attaches += 1;
      return attaches === 1
        ? new Promise<void>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve();
    },
    detach: async () => assert.fail('the replacement session is in use'),
    initializeTimeoutMs: 20,
  });
  await assert.rejects(
    coordinator.run(7, async () => {}),
    { code: 'TIMEOUT' }
  );
  await coordinator.run(7, async () => {
    answer();
    await nextTick();
  });
  assert.equal(coordinator.attachedTabs.has(7), true);
});

test('an ownership probe that never answers frees the tab', async () => {
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      throw new Error('Another debugger is already attached to the tab');
    },
    detach: async () => {},
    ownsAttachment: never,
    initializeTimeoutMs: 20,
  });
  await assert.rejects(
    coordinator.run(7, async () => {}),
    { code: 'TIMEOUT' }
  );
  assert.equal(coordinator.pendingByTab.has(7), false);
});

test('owners hear once that a session was discarded, and it is closed once', async () => {
  for (const stage of ['initialize', 'hold'] as const) {
    const events: string[] = [];
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {},
      detach: async () => void events.push('detach'),
      initialize: stage === 'initialize' ? never : async () => {},
      onSessionDiscarded: () => events.push('discarded'),
      laneTimeoutMs: 20,
      initializeTimeoutMs: 20,
    });
    await assert.rejects(
      coordinator.acquire(7, stage === 'hold' ? never : undefined),
      (error: { details?: Record<string, unknown> }) => error.details?.sessionDiscarded === true
    );
    assert.deepEqual(events, ['detach', 'discarded'], stage);
  }
});

test('a dialog command that times out does not claim that the session was discarded', async () => {
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => assert.fail('a hold still uses the session'),
    onSessionDiscarded: () => assert.fail('the session is still open'),
    laneTimeoutMs: 20,
  });
  await coordinator.acquire(7);
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Hi' });
  await assert.rejects(
    coordinator.runForDialog(7, never),
    (error: { code?: string; message: string; details?: Record<string, unknown> }) =>
      error.code === 'TIMEOUT' &&
      !('sessionDiscarded' in (error.details ?? {})) &&
      !/discarded/.test(error.message)
  );
  assert.equal(coordinator.attachedTabs.has(7), true);
});

test('an owner command that never answers ends the session for every owner', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => void events.push('attach'),
    detach: async () => void events.push('detach'),
    onSessionDiscarded: () => events.push('discarded'),
    initializeTimeoutMs: 20,
  });
  await coordinator.acquire(7);
  assert.equal(await coordinator.runOwnerCommand({ tabId: 7 }, async () => 'ok'), 'ok');
  await assert.rejects(
    coordinator.runOwnerCommand({ tabId: 7 }, async () => {
      throw new Error('Refused');
    }),
    /Refused/
  );
  assert.equal(coordinator.attachedTabs.has(7), true);

  const running = assert.rejects(coordinator.run(7, never), { code: 'REQUEST_CANCELED' });
  await assert.rejects(
    coordinator.runOwnerCommand({ tabId: 7 }, never),
    (error: { code?: string; details?: Record<string, unknown> }) =>
      error.code === 'TIMEOUT' && error.details?.sessionDiscarded === true
  );
  await running;
  assert.deepEqual(events, ['attach', 'detach', 'discarded']);
  assert.equal(coordinator.holdsByTab.has(7), false);
  assert.equal(await coordinator.run(7, async () => 'fresh'), 'fresh');
});

test('an open dialog does not count as a lost reply', async () => {
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {},
    detach: async () => assert.fail('the dialog must stay reachable'),
    initializeTimeoutMs: 10,
  });
  await coordinator.acquire(7);
  coordinator.handleEvent(7, 'Page.javascriptDialogOpening', { type: 'alert', message: 'Hi' });
  let answer!: (value: string) => void;
  const command = coordinator.runOwnerCommand(
    { tabId: 7 },
    () =>
      new Promise<string>((resolve) => {
        answer = resolve;
      })
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  coordinator.handleEvent(7, 'Page.javascriptDialogClosed', {});
  answer('applied');
  assert.equal(await command, 'applied');
});

test('an owner command of a closed session cannot end the next one', async () => {
  const events: string[] = [];
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => void events.push('attach'),
    detach: async () => void events.push('detach'),
    onSessionDiscarded: () => assert.fail('the next session is healthy'),
    initializeTimeoutMs: 30,
  });
  const target = { tabId: 7 };
  await coordinator.acquire(7);
  const lost = assert.rejects(coordinator.runOwnerCommand(target, never), {
    code: 'REQUEST_CANCELED',
  });
  await coordinator.release(7);
  await lost;
  await assert.rejects(
    coordinator.runOwnerCommand(target, async () => assert.fail('belongs to the old session')),
    { code: 'REQUEST_CANCELED' }
  );

  // Access cleanup ends the session without waiting for its owners.
  await coordinator.acquire(7);
  const stale = assert.rejects(coordinator.runOwnerCommand({ tabId: 7 }, never), {
    code: 'REQUEST_CANCELED',
  });
  await coordinator.discard(7);
  const result = await coordinator.run(7, async () => {
    await stale;
    return 'healthy';
  });
  assert.equal(result, 'healthy');
  assert.deepEqual(events, ['attach', 'detach', 'attach', 'detach', 'attach']);
});

test('a late attach is closed when the attempt that replaced it fails too', async () => {
  const events: string[] = [];
  let answer!: () => void;
  let attaches = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: () => {
      attaches += 1;
      if (attaches > 1) throw new Error('Another debugger is already attached to the tab');
      return new Promise<void>((resolve) => {
        answer = resolve;
      });
    },
    detach: async () => void events.push('detach'),
    ownsAttachment: () => {
      answer();
      return never();
    },
    initializeTimeoutMs: 20,
  });
  for (const attempt of ['first', 'second'])
    await assert.rejects(
      coordinator.run(7, async () => assert.fail(attempt)),
      { code: 'TIMEOUT' }
    );
  await nextTick();
  assert.deepEqual(events, ['detach']);
  assert.equal(coordinator.attachedTabs.has(7), false);
});

test('a detach that Chrome never confirms does not hold the tab', async () => {
  for (const path of ['initialize', 'idle', 'discard'] as const) {
    let detaches = 0;
    const coordinator = new TabDebuggerCoordinator({
      attach: async () => {},
      detach: () => {
        detaches += 1;
        return detaches === 1 ? never() : Promise.resolve();
      },
      initialize: async () => {
        if (path === 'initialize' && detaches === 0) throw new Error('Page.enable failed');
      },
      burstIdleMs: 1,
      initializeTimeoutMs: 20,
    });
    const first = coordinator.run(7, async () => {});
    if (path === 'initialize') await assert.rejects(first, /Page\.enable failed/);
    else await first;
    if (path === 'discard') await coordinator.discard(7);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(detaches, 1, path);
    assert.equal(await coordinator.run(7, async () => 'next'), 'next', path);
  }
});

test('a retried read is not stopped by a sibling command of the lost session', async () => {
  let attaches = 0;
  const coordinator = new TabDebuggerCoordinator({
    attach: async () => {
      attaches += 1;
    },
    detach: async () => {},
  });
  const targets = new Set<object>();
  const result = await coordinator.run(
    7,
    async (target) => {
      targets.add(target);
      const [box] = await Promise.all([
        coordinator.untilDetached(target, async () => {
          if (attaches === 1) throw new Error('Detached while handling command.');
          return 'box';
        }),
        coordinator.untilDetached(target, () => (attaches === 1 ? never() : Promise.resolve())),
      ]);
      return box;
    },
    { retryDetached: true }
  );
  assert.equal(result, 'box');
  assert.deepEqual([attaches, targets.size], [2, 2]);
});
