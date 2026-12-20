/**
 * DSML stream suppression must release when prose follows a closed block.
 *
 * `_trackDsml` set `_dsmlSuppress = true` on the first DSML tool block but
 * never reset it (the close-tag branch was a no-op), and the flag is
 * bridge-level — so after any tool call every later prose chunk was dropped
 * by the stream gate and the free-deepseek streaming/result card never
 * appeared (only the ~10-char end-of-stream leftover leaked through).
 * Pure close-tag filler (tokenizer repetition loop) must NOT release: the
 * early-abort counter in the stream loop relies on suppression staying on.
 * (`@anchor:dsml-stream-suppression`)
 */

jest.mock('vscode', () => {
  const noop = () => undefined;
  const recursive: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : recursive),
    apply: () => recursive,
    construct: () => recursive,
  });
  return new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (prop === 'workspace') {
          return {
            workspaceFolders: [],
            getConfiguration: () => ({ get: (_k: string, d?: any) => d }),
            onDidChangeWorkspaceFolders: () => ({ dispose: noop }),
          };
        }
        if (prop === 'window') {
          return { showErrorMessage: noop, showInformationMessage: noop };
        }
        if (prop === 'EventEmitter') {
          return class {
            event = () => ({ dispose: noop });
            fire = noop;
            dispose = noop;
          };
        }
        return recursive;
      },
    },
  );
}, { virtual: true });

jest.mock('../../vscode', () => require('vscode'), { virtual: true });

import { AgentBridge } from '../AgentBridge';

/** Fresh tracker state, mirroring the per-iteration reset in the stream loop. */
function makeTracker(): any {
  const bridge = Object.create(AgentBridge.prototype) as any;
  bridge._dsmlSuppress = false;
  bridge._dsmlClosed = false;
  bridge._dsmlBuf = '';
  bridge._dsmlFillerChunks = 0;
  return bridge;
}

const OPEN = '<｜｜DSML｜｜invoke name="list_directory">';
const PARAM = '<｜｜DSML｜｜parameter name="path">tasks</｜｜DSML｜｜parameter>';
const CLOSE = '</｜｜DSML｜｜invoke>';

describe('AgentBridge DSML stream suppression', () => {
  it('suppresses while inside a DSML block and releases on following prose', () => {
    const t = makeTracker();
    for (const chunk of [OPEN, PARAM, CLOSE]) t._trackDsml(chunk);
    expect(t._dsmlSuppress).toBe(true);

    t._trackDsml('Here is the');
    expect(t._dsmlSuppress).toBe(false);
    expect(t._dsmlClosed).toBe(false);
  });

  it('does not release on repeated close-tag filler (repetition loop)', () => {
    const t = makeTracker();
    t._trackDsml(OPEN);
    t._trackDsml(CLOSE);
    for (let i = 0; i < 5; i++) t._trackDsml('</｜｜DSML｜｜>');
    expect(t._dsmlSuppress).toBe(true);
  });

  it('re-arms suppression on a second DSML block after release', () => {
    const t = makeTracker();
    for (const chunk of [OPEN, PARAM, CLOSE, 'Some prose answer. ', OPEN]) {
      t._trackDsml(chunk);
    }
    expect(t._dsmlSuppress).toBe(true);
    expect(t._dsmlClosed).toBe(false);
  });

  it('releases when prose arrives in the same chunk as the close tag', () => {
    const t = makeTracker();
    t._trackDsml(OPEN);
    t._trackDsml(PARAM);
    t._trackDsml(CLOSE + ' Done — no changes needed.');
    expect(t._dsmlSuppress).toBe(false);
  });

  it('handles a close tag straddling chunk boundaries', () => {
    const t = makeTracker();
    t._trackDsml(OPEN);
    t._trackDsml(PARAM);
    t._trackDsml('</｜｜DSML｜｜inv');
    expect(t._dsmlSuppress).toBe(true);
    t._trackDsml('oke>');
    expect(t._dsmlSuppress).toBe(true);
    t._trackDsml('Final answer text');
    expect(t._dsmlSuppress).toBe(false);
  });
});
