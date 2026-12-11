/**
 * Tool-call arguments must reach tool handlers as a plain object with
 * top-level fields (`path`, `pattern`, `command`, ...).
 *
 * Providers and text parsers hand over different shapes: an object, a JSON
 * string, or an object still wrapped in one `arguments`/`args`/`input` key
 * whose value is itself a JSON string. The last shape made `list_directory`
 * fail with `The "path" argument must be of type string. Received undefined`.
 * (`@anchor:tool-argument-normalization`)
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
import { guardToolCall } from '../toolGuard';

describe('AgentBridge.normalizeToolArguments', () => {
  it('AC1: unwraps a double-encoded arguments string', () => {
    const args = { arguments: '{"path":"vscode-app/src","recursive":true}' };
    expect(AgentBridge.normalizeToolArguments(args)).toEqual({ path: 'vscode-app/src', recursive: true });
  });

  it('AC2: parses a bare JSON string', () => {
    expect(AgentBridge.normalizeToolArguments('{"pattern":"search_files","path":"src"}'))
      .toEqual({ pattern: 'search_files', path: 'src' });
  });

  it('AC3: leaves flat arguments untouched', () => {
    const flat = { path: 'vscode-app/src', recursive: true };
    expect(AgentBridge.normalizeToolArguments(flat)).toEqual(flat);
  });

  it('AC4: keeps a genuine `arguments` parameter when it is not the only key', () => {
    const args = { arguments: 'payload', path: 'a.ts' };
    expect(AgentBridge.normalizeToolArguments(args)).toEqual({ arguments: 'payload', path: 'a.ts' });
  });

  it('AC5: unwraps nested layers (string inside object inside string)', () => {
    const wire = JSON.stringify({ arguments: JSON.stringify({ path: 'x', limit: 10 }) });
    expect(AgentBridge.normalizeToolArguments(wire)).toEqual({ path: 'x', limit: 10 });
  });

  it('AC6: tolerates non-JSON, null and array input', () => {
    expect(AgentBridge.normalizeToolArguments('C:\\tmp\\file.txt')).toEqual({});
    expect(AgentBridge.normalizeToolArguments(undefined)).toEqual({});
    expect(AgentBridge.normalizeToolArguments(null)).toEqual({});
    expect(AgentBridge.normalizeToolArguments(['a'])).toEqual({});
  });
});

describe('parseToolCallsFromText argument shapes', () => {
  const bridge = Object.create(AgentBridge.prototype) as any;
  bridge.log = () => undefined;

  const parse = (text: string) => bridge.parseToolCallsFromText(text, 1);

  it('AC7: DSML invoke with a JSON-string `arguments` param yields top-level fields', () => {
    const text = '<｜｜DSML｜｜invoke name="list_directory">' +
      '<｜｜DSML｜｜parameter name="arguments">{"path":"vscode-app/src","recursive":true}</｜｜DSML｜｜parameter>' +
      '</｜｜DSML｜｜invoke>';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('list_directory');
    expect(calls[0].arguments).toEqual({ path: 'vscode-app/src', recursive: true });
  });

  it('AC8: nested {"name","arguments"} JSON with a string payload is unwrapped', () => {
    const text = '{"name":"search_files","arguments":"{\\"pattern\\":\\"foo\\",\\"path\\":\\"src\\"}"}';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].arguments).toEqual({ pattern: 'foo', path: 'src' });
  });

  it('AC9: DSML <invoke> whose only parameter is a JSON-string payload is unwrapped', () => {
    const text = '<｜｜DSML｜｜invoke name="read_file">' +
      '<｜｜DSML｜｜parameter name="args">{"path":"src/main.ts","limit":20}</｜｜DSML｜｜parameter>' +
      '</｜｜DSML｜｜invoke>';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].arguments).toEqual({ path: 'src/main.ts', limit: 20 });
  });

  it('AC10: <tool_call> tag wrapping a name/arguments object is extracted', () => {
    const text = '<tool_call>{"name":"read_file","arguments":{"path":"src/main.ts"}}</tool_call>';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('read_file');
    expect(calls[0].arguments).toEqual({ path: 'src/main.ts' });
  });

  it('AC11: unclosed <tool_call> tag with a toolname{...} prefix is recovered', () => {
    const text = '<tool_call>read_file{"path":"vscode-app/package.json"}';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('read_file');
    expect(calls[0].arguments).toEqual({ path: 'vscode-app/package.json' });
  });

  it('AC12: bare toolname{...} prefix (no tag) is extracted', () => {
    const calls = parse('list_directory{"path":"vscode-app","recursive":false}');
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('list_directory');
    expect(calls[0].arguments).toEqual({ path: 'vscode-app', recursive: false });
  });

  it('AC13: a mangled name that swallowed JSON is sanitised to the tool token', () => {
    expect(AgentBridge.normalizeToolName('read_file"path":"vscode-app/package.json"}'))
      .toBe('read_file');
    expect(AgentBridge.normalizeToolName('list_directory\n')).toBe('list_directory');
    expect(AgentBridge.normalizeToolName('search_files')).toBe('search_files');
  });

  it('AC14: truncated JSON (missing closing braces) is repaired and extracted', () => {
    const text = '{"name":"smart_search","arguments":{"query":"collapsed card layout"';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('smart_search');
    expect(calls[0].arguments).toEqual({ query: 'collapsed card layout' });
  });

  it('AC15: a key with a missing value ("recursive":}) is repaired to null', () => {
    const text = '{"name":"list_directory","arguments":{"path":".","recursive":}}';
    const calls = parse(text);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('list_directory');
    expect(calls[0].arguments).toEqual({ path: '.', recursive: null });
  });

  it('AC16: hybrid edit {new_string, replace-as-old} canonicalizes to {search, replace}', () => {
    // Observed payload shape: new_string held the NEW text, replace held
    // the OLD text. Guard-only check blocked it as EDIT_EMPTY_MATCH before
    // the handler normalization could run.
    const args = {
      path: 'vscode-app/resources/agent-tab.html',
      edits: [{ new_string: '.state-sidebar{width:30px}', replace: '.state-sidebar{width:0}' }],
    };
    expect(AgentBridge.normalizeToolArguments(args)).toEqual({
      path: 'vscode-app/resources/agent-tab.html',
      edits: [{ search: '.state-sidebar{width:0}', replace: '.state-sidebar{width:30px}' }],
    });
  });

  it('AC17: old_string/new_string edits canonicalize; canonical edits untouched', () => {
    expect(AgentBridge.normalizeToolArguments({
      path: 'a.ts', edits: [{ old_string: 'old', new_string: 'new' }],
    })).toEqual({ path: 'a.ts', edits: [{ search: 'old', replace: 'new' }] });
    const canonical = { path: 'a.ts', edits: [{ search: 'old', replace: 'new', lineHint: 3 }] };
    expect(AgentBridge.normalizeToolArguments(canonical)).toEqual(canonical);
  });

  it('AC18: toolGuard passes hybrid/alias edits, still blocks truly empty search', () => {
    expect(guardToolCall('apply_edits', {
      path: 'a.ts', edits: [{ new_string: 'new', replace: 'old' }],
    }).ok).toBe(true);
    expect(guardToolCall('apply_edits', {
      path: 'a.ts', edits: [{ old_string: 'old', new_string: 'new' }],
    }).ok).toBe(true);
    const blocked = guardToolCall('apply_edits', { path: 'a.ts', edits: [{ search: '', replace: 'new' }] });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('EDIT_EMPTY_MATCH');
  });
});
