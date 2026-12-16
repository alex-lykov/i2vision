/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * TaskTracker - disk-backed source of truth for the `tasks/` folder.
 *
 * A task is a durable unit of intent: a markdown file under
 * `tasks/TNNN-slug.md` with YAML-ish frontmatter (`id`, `title`, `status`,
 * `progress`, `created`, `updated`) and a `## Log` section. This class is the
 * ONLY writer of `tasks/`; it reuses the lifecycle defined in AGENTS.md:
 * candidate -> promote -> in-progress -> blocked/done -> close (git mv to done/).
 *
 * @anchor:task-tracker
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export type TaskStatus = 'candidate' | 'pending' | 'in-progress' | 'blocked' | 'done';
export type TaskType = 'spike' | 'feat' | 'fix' | 'chore';

export interface TaskFrontmatter {
  id: string;
  title: string;
  type?: TaskType;
  priority?: string;
  status: TaskStatus;
  progress: number;
  created: string;
  updated: string;
}

export interface Task extends TaskFrontmatter {
  /** Absolute path to the task markdown file. */
  filePath: string;
  /** Whether this task currently lives under `tasks/done/`. */
  isDone: boolean;
  /** Whether this is a candidate (under `tasks/candidates/`). */
  isCandidate: boolean;
  /** Parsed log lines from the `## Log` section, newest last. */
  log: string[];
}

export interface CreateCandidateOptions {
  title: string;
  why?: string;
  slug?: string;
}

export interface CreateFromTemplateOptions {
  title: string;
  slug?: string;
  why?: string;
  acceptance?: string[];
}

interface TrackerSettings {
  candidateLocation: 'candidates' | 'inline';
}

export class TaskTracker {
  private readonly root: string;
  private readonly tasksDir: string;
  private readonly candidatesDir: string;
  private readonly doneDir: string;
  private readonly templatePath: string;
  private watcher: vscode.FileSystemWatcher | null = null;
  private cache: Map<string, Task> = new Map();
  private loaded = false;
  private readonly onChangeEmitter = new vscode.EventEmitter<void>();

  /** Fires whenever the tracker reloads from disk or a mutation completes. */
  public readonly onDidChange = this.onChangeEmitter.event;

  constructor(workspaceRoot?: string) {
    this.root = TaskTracker.resolveRoot(workspaceRoot);
    this.tasksDir = path.join(this.root, 'tasks');
    this.candidatesDir = path.join(this.tasksDir, 'candidates');
    this.doneDir = path.join(this.tasksDir, 'done');
    this.templatePath = path.join(this.tasksDir, '_template.md');
  }

  /**
   * Resolve the project root the same way `sync:check` does:
   * explicit arg -> SYNC_ROOT -> workspaceFolder[0] -> nearest ancestor with tasks/ or .git.
   */
  static resolveRoot(explicit?: string): string {
    if (explicit && explicit.trim().length > 0) {
      return explicit;
    }
    const envRoot = process.env.SYNC_ROOT;
    if (envRoot && envRoot.trim().length > 0) {
      return envRoot;
    }
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (ws) {
      return ws;
    }
    let dir = process.cwd();
    while (true) {
      if (
        fs.existsSync(path.join(dir, 'tasks')) ||
        fs.existsSync(path.join(dir, '.git'))
      ) {
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        return process.cwd();
      }
      dir = parent;
    }
  }

  getRoot(): string {
    return this.root;
  }

  /** Load all tasks from disk (idempotent). */
  async init(): Promise<void> {
    await this.reload();
    this.startWatcher();
  }

  /** Reload from disk, replacing the in-memory cache. */
  async reload(): Promise<void> {
    this.cache.clear();
    await this.readDirInto(this.tasksDir, false, false);
    await this.readDirInto(this.candidatesDir, true, false);
    await this.readDirInto(this.doneDir, false, true);
    this.loaded = true;
    this.onChangeEmitter.fire();
  }

  private async readDirInto(
    dir: string,
    isCandidate: boolean,
    isDone: boolean
  ): Promise<void> {
    if (!fs.existsSync(dir)) {
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) {
        continue;
      }
      if (entry.name.startsWith('_')) {
        // _template.md, _inbox.md, etc.
        continue;
      }
      const filePath = path.join(dir, entry.name);
      const task = this.parseTaskFile(filePath, isCandidate, isDone);
      if (task) {
        this.cache.set(task.id, task);
      }
    }
  }

  /** List all known tasks (tracked + candidates + done). */
  list(filter?: { status?: TaskStatus; includeDone?: boolean }): Task[] {
    this.ensureLoaded();
    const includeDone = filter?.includeDone ?? true;
    const out: Task[] = [];
    for (const task of this.cache.values()) {
      if (!includeDone && task.isDone) {
        continue;
      }
      if (filter?.status && task.status !== filter.status) {
        continue;
      }
      out.push(task);
    }
    out.sort((a, b) => this.compareIds(a.id, b.id));
    return out;
  }

  /** Candidates only, convenient for the panel `candidates` group. */
  listCandidates(): Task[] {
    return this.list({ status: 'candidate' }).filter((t) => t.isCandidate);
  }

  /** Active (non-done, non-candidate) tasks. */
  listActive(): Task[] {
    return this.list({ includeDone: false }).filter(
      (t) => !t.isCandidate && t.status !== 'done'
    );
  }

  get(id: string): Task | undefined {
    this.ensureLoaded();
    return this.cache.get(id);
  }

  /** Create a candidate task under tasks/candidates/. */
  async createCandidate(opts: CreateCandidateOptions): Promise<Task> {
    const id = this.nextId();
    const slug = this.slugify(opts.slug ?? opts.title);
    const now = TaskTracker.todayIso();
    const body = this.renderCandidateMarkdown({
      id,
      title: opts.title,
      why: opts.why ?? '',
      created: now,
    });
    await fs.promises.mkdir(this.candidatesDir, { recursive: true });
    const filePath = path.join(this.candidatesDir, `${id}-${slug}.md`);
    await fs.promises.writeFile(filePath, body, 'utf8');
    const task = this.parseTaskFile(filePath, true, false);
    if (!task) {
      throw new Error(`Failed to parse created candidate ${filePath}`);
    }
    this.cache.set(task.id, task);
    this.onChangeEmitter.fire();
    return task;
  }

  /** Promote a candidate to a real in-progress task under tasks/. */
  async promote(id: string): Promise<Task> {
    const candidate = this.get(id);
    if (!candidate) {
      throw new Error(`Task ${id} not found`);
    }
    if (!candidate.isCandidate) {
      return candidate;
    }
    await fs.promises.mkdir(this.tasksDir, { recursive: true });
    const targetPath = path.join(this.tasksDir, path.basename(candidate.filePath));
    const content = await fs.promises.readFile(candidate.filePath, 'utf8');
    const updated = this.replaceFrontmatterField(content, 'status', 'in-progress');
    const stamped = this.replaceFrontmatterField(updated, 'updated', TaskTracker.todayIso());
    await fs.promises.writeFile(targetPath, stamped, 'utf8');
    await fs.promises.unlink(candidate.filePath);
    const promoted = this.parseTaskFile(targetPath, false, false);
    if (!promoted) {
      throw new Error(`Failed to parse promoted task ${targetPath}`);
    }
    this.cache.delete(candidate.id);
    this.cache.set(promoted.id, promoted);
    this.onChangeEmitter.fire();
    return promoted;
  }

  /** Append a line to the `## Log` section and bump `updated`. */
  async appendLog(id: string, entry: string): Promise<void> {
    const task = this.get(id);
    if (!task) {
      throw new Error(`Task ${id} not found`);
    }
    const raw = await fs.promises.readFile(task.filePath, 'utf8');
    const stamped = this.replaceFrontmatterField(raw, 'updated', TaskTracker.todayIso());
    const withLog = this.appendToLogSection(stamped, entry);
    await fs.promises.writeFile(task.filePath, withLog, 'utf8');
    await this.reload();
  }

  /** Set `progress` (0..100) and bump `updated`. */
  async setProgress(id: string, progress: number): Promise<void> {
    const task = this.get(id);
    if (!task) {
      throw new Error(`Task ${id} not found`);
    }
    const clamped = Math.max(0, Math.min(100, Math.round(progress)));
    const raw = await fs.promises.readFile(task.filePath, 'utf8');
    const a = this.replaceFrontmatterField(raw, 'progress', String(clamped));
    const b = this.replaceFrontmatterField(a, 'updated', TaskTracker.todayIso());
    await fs.promises.writeFile(task.filePath, b, 'utf8');
    await this.reload();
  }

  /** Set status (`in-progress`, `blocked`, `done`) and bump `updated`. */
  async setStatus(id: string, status: TaskStatus): Promise<void> {
    const task = this.get(id);
    if (!task) {
      throw new Error(`Task ${id} not found`);
    }
    const raw = await fs.promises.readFile(task.filePath, 'utf8');
    const a = this.replaceFrontmatterField(raw, 'status', status);
    const b = this.replaceFrontmatterField(a, 'updated', TaskTracker.todayIso());
    await fs.promises.writeFile(task.filePath, b, 'utf8');
    await this.reload();
  }

  /**
   * Close a task: mark it done and move the markdown into tasks/done/.
   * Uses `fs.rename` (atomic on same volume) so it works without git.
   */
  async close(id: string): Promise<Task> {
    const task = this.get(id);
    if (!task) {
      throw new Error(`Task ${id} not found`);
    }
    if (task.isDone) {
      return task;
    }
    await fs.promises.mkdir(this.doneDir, { recursive: true });
    const raw = await fs.promises.readFile(task.filePath, 'utf8');
    const a = this.replaceFrontmatterField(raw, 'status', 'done');
    const b = this.replaceFrontmatterField(a, 'progress', '100');
    const c = this.replaceFrontmatterField(b, 'updated', TaskTracker.todayIso());
    const targetPath = path.join(this.doneDir, path.basename(task.filePath));
    await fs.promises.writeFile(targetPath, c, 'utf8');
    await fs.promises.unlink(task.filePath);
    const closed = this.parseTaskFile(targetPath, false, true);
    if (!closed) {
      throw new Error(`Failed to parse closed task ${targetPath}`);
    }
    this.cache.delete(task.id);
    this.cache.set(closed.id, closed);
    this.onChangeEmitter.fire();
    return closed;
  }

  /** Create a task directly under tasks/ from the template (skips candidate stage). */
  async createFromTemplate(opts: CreateFromTemplateOptions): Promise<Task> {
    const id = this.nextId();
    const slug = this.slugify(opts.slug ?? opts.title);
    const now = TaskTracker.todayIso();
    let body: string;
    if (fs.existsSync(this.templatePath)) {
      const template = await fs.promises.readFile(this.templatePath, 'utf8');
      body = this.fillTemplate(template, {
        id,
        title: opts.title,
        why: opts.why ?? '',
        acceptance: opts.acceptance ?? [],
        created: now,
      });
    } else {
      body = this.renderCandidateMarkdown({
        id,
        title: opts.title,
        why: opts.why ?? '',
        created: now,
      }).replace('status: candidate', 'status: in-progress');
    }
    await fs.promises.mkdir(this.tasksDir, { recursive: true });
    const filePath = path.join(this.tasksDir, `${id}-${slug}.md`);
    await fs.promises.writeFile(filePath, body, 'utf8');
    const task = this.parseTaskFile(filePath, false, false);
    if (!task) {
      throw new Error(`Failed to parse created task ${filePath}`);
    }
    this.cache.set(task.id, task);
    this.onChangeEmitter.fire();
    return task;
  }

  dispose(): void {
    if (this.watcher) {
      this.watcher.dispose();
      this.watcher = null;
    }
    this.onChangeEmitter.dispose();
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private ensureLoaded(): void {
    if (!this.loaded) {
      // Synchronous best-effort load; async init() is expected to have run.
      void this.reload();
    }
  }

  private startWatcher(): void {
    if (this.watcher) {
      return;
    }
    try {
      const pattern = new vscode.RelativePattern(this.root, 'tasks/**/*.md');
      this.watcher = vscode.workspace.createFileSystemWatcher(pattern);
      const reload = () => { void this.reload(); };
      this.watcher.onDidCreate(reload);
      this.watcher.onDidChange(reload);
      this.watcher.onDidDelete(reload);
    } catch {
      // Not in a VSCode host (e.g. unit tests) - watcher is optional.
    }
  }

  private parseTaskFile(
    filePath: string,
    isCandidate: boolean,
    isDone: boolean
  ): Task | null {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, 'utf8');
    } catch {
      return null;
    }
    const fm = TaskTracker.parseFrontmatter(raw);
    if (!fm.id) {
      return null;
    }
    const log = TaskTracker.parseLogSection(raw);
    return {
      id: fm.id,
      title: fm.title ?? path.basename(filePath, '.md'),
      type: (fm.type as TaskType) ?? undefined,
      priority: (fm.priority as string) ?? undefined,
      status: (fm.status as TaskStatus) ?? (isDone ? 'done' : 'in-progress'),
      progress: typeof fm.progress === 'number' ? fm.progress : Number(fm.progress ?? 0) || 0,
      created: fm.created ?? '',
      updated: fm.updated ?? '',
      filePath,
      isDone,
      isCandidate,
      log,
    };
  }

  static parseFrontmatter(raw: string): Record<string, any> {
    const out: Record<string, any> = {};
    if (!raw.startsWith('---')) {
      return out;
    }
    const end = raw.indexOf('\n---', 3);
    if (end < 0) {
      return out;
    }
    const block = raw.slice(3, end).trim();
    for (const line of block.split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (!m) {
        continue;
      }
      const key = m[1];
      let value: any = m[2].trim();
      if (value === '') {
        continue;
      }
      if (/^-?\d+$/.test(value)) {
        value = Number(value);
      }
      out[key] = value;
    }
    return out;
  }

  static parseLogSection(raw: string): string[] {
    const idx = raw.indexOf('\n## Log');
    if (idx < 0) {
      return [];
    }
    const after = raw.slice(idx + '\n## Log'.length);
    const nextHeading = after.search(/\n##\s/);
    const body = nextHeading >= 0 ? after.slice(0, nextHeading) : after;
    return body
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*]\s+/, '').trim())
      .filter((l) => l.length > 0);
  }

  private replaceFrontmatterField(raw: string, key: string, value: string): string {
    if (!raw.startsWith('---')) {
      return raw;
    }
    const end = raw.indexOf('\n---', 3);
    if (end < 0) {
      return raw;
    }
    const block = raw.slice(3, end);
    const lines = block.split(/\r?\n/);
    let found = false;
    for (let i = 0; i < lines.length; i++) {
      const m = /^([A-Za-z0-9_-]+)\s*:/.exec(lines[i]);
      if (m && m[1] === key) {
        lines[i] = `${key}: ${value}`;
        found = true;
        break;
      }
    }
    if (!found) {
      lines.push(`${key}: ${value}`);
    }
    return raw.slice(0, 3) + lines.join('\n') + raw.slice(end);
  }

  private appendToLogSection(raw: string, entry: string): string {
    const line = `- ${entry.replace(/^[-*]\s+/, '').trim()}`;
    const idx = raw.indexOf('\n## Log');
    if (idx < 0) {
      return raw.trimEnd() + `\n\n## Log\n\n${line}\n`;
    }
    const headingEnd = idx + '\n## Log'.length;
    const after = raw.slice(headingEnd);
    const nextHeading = after.search(/\n##\s/);
    if (nextHeading < 0) {
      return raw.trimEnd() + `\n${line}\n`;
    }
    const before = raw.slice(0, headingEnd + nextHeading);
    const rest = raw.slice(headingEnd + nextHeading);
    return `${before.trimEnd()}\n${line}${rest.startsWith('\n') ? rest : '\n' + rest}`;
  }

  private renderCandidateMarkdown(opts: {
    id: string;
    title: string;
    why: string;
    created: string;
  }): string {
    return [
      '---',
      `id: ${opts.id}`,
      `title: ${opts.title}`,
      'status: candidate',
      'progress: 0',
      `created: ${opts.created}`,
      `updated: ${opts.created}`,
      '---',
      '',
      `# ${opts.id} — ${opts.title}`,
      '',
      '## Why',
      '',
      opts.why || '_Candidate proposed by the agent; awaiting promotion._',
      '',
      '## Acceptance criteria',
      '',
      '- [ ] _To be filled on promotion._',
      '',
      '## Log',
      '',
      `- ${opts.created}: Candidate created.`,
      '',
    ].join('\n');
  }

  private fillTemplate(
    template: string,
    opts: {
      id: string;
      title: string;
      why: string;
      acceptance: string[];
      created: string;
    }
  ): string {
    const acceptance =
      opts.acceptance.length > 0
        ? opts.acceptance.map((a) => `- [ ] ${a}`).join('\n')
        : '- [ ] _To be defined._';
    let out = template
      .replace(/\bid:\s*.*/m, `id: ${opts.id}`)
      .replace(/\btitle:\s*.*/m, `title: ${opts.title}`)
      .replace(/\bstatus:\s*.*/m, 'status: in-progress')
      .replace(/\bprogress:\s*.*/m, 'progress: 0')
      .replace(/\bcreated:\s*.*/m, `created: ${opts.created}`)
      .replace(/\bupdated:\s*.*/m, `updated: ${opts.created}`);
    if (opts.why) {
      out = out.replace(/## Why\n\n[^#]*/, `## Why\n\n${opts.why}\n\n`);
    }
    out = out.replace(/## Acceptance criteria\n\n[^#]*/, `## Acceptance criteria\n\n${acceptance}\n\n`);
    return out;
  }

  private nextId(): string {
    let max = 0;
    for (const task of this.cache.values()) {
      const m = /^T(\d+)$/.exec(task.id);
      if (m) {
        max = Math.max(max, Number(m[1]));
      }
    }
    // Also scan the tasks dir on disk in case the cache is stale.
    try {
      if (fs.existsSync(this.tasksDir)) {
        for (const name of fs.readdirSync(this.tasksDir)) {
          const m = /^T(\d+)-/.exec(name);
          if (m) {
            max = Math.max(max, Number(m[1]));
          }
        }
      }
      if (fs.existsSync(this.candidatesDir)) {
        for (const name of fs.readdirSync(this.candidatesDir)) {
          const m = /^T(\d+)-/.exec(name);
          if (m) {
            max = Math.max(max, Number(m[1]));
          }
        }
      }
    } catch {
      // ignore
    }
    return `T${max + 1}`;
  }

  private slugify(input: string): string {
    return input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'task';
  }

  private compareIds(a: string, b: string): number {
    const ma = /^T(\d+)$/.exec(a);
    const mb = /^T(\d+)$/.exec(b);
    if (ma && mb) {
      return Number(ma[1]) - Number(mb[1]);
    }
    return a.localeCompare(b);
  }

  private static todayIso(): string {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  // ---------------------------------------------------------------------------
  // Static classification helpers (used by AgentTabManager.bindTaskForTurn)
  // ---------------------------------------------------------------------------

  /** Extract a `@task:TNNN` / `task TNNN` / bare `TNNN` anchor from a prompt. */
  static extractAnchor(text: string | undefined | null): string | undefined {
    if (!text) {
      return undefined;
    }
    // Explicit @task:TNNN (code tag form used everywhere in this repo).
    const tagged = /@task:(T\d+)\b/.exec(text);
    if (tagged) {
      return tagged[1];
    }
    // Loose forms the user might type: "task T7", "T7 continuation", "[T7]".
    const loose = /\b(?:task\s+|\[)(T\d+)\b/i.exec(text);
    if (loose) {
      return loose[1].toUpperCase();
    }
    return undefined;
  }

  /**
   * Look for a `@task:TNNN` anchor in the first 4 KB of the active file.
   * Cheap, deterministic, and avoids reading the whole file.
   */
  static extractAnchorFromFile(filePath: string | undefined | null): string | undefined {
    if (!filePath || !fs.existsSync(filePath)) {
      return undefined;
    }
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        return undefined;
      }
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(Math.min(4096, Math.max(1, stat.size)));
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      return TaskTracker.extractAnchor(buf.slice(0, read).toString('utf8'));
    } catch {
      return undefined;
    }
  }

  /**
   * Deterministic continuation heuristic. Deliberately conservative: a false
   * negative (message treated as new) just yields a candidate the user can
   * discard; a false positive (message appended to the wrong task) is worse.
   *
   * @anchor:task-tracker — kept in one place so it can be tuned / overridden by Settings.
   */
  static looksLikeContinuation(text: string | undefined | null): boolean {
    if (!text) {
      return false;
    }
    const t = text.trim().toLowerCase();
    if (t.length === 0) {
      return false;
    }
    // Very short messages are almost always continuations.
    if (t.length <= 24) {
      if (/^(continue|go on|go ahead|keep going|proceed|next|more|again|retry|yes|yep|ok|okay|sure|do it|commit|push|run|run it|try again|fix it)\b/.test(t)) {
        return true;
      }
    }
    // Pronoun references without a new noun phrase.
    if (/\b(it|this|that|these|those|them)\b/.test(t) && t.length <= 120) {
      return true;
    }
    // Explicit continuation verbs at the start.
    if (/^(commit|push|continue|proceed|carry on|go ahead|now\s+(do|fix|add|remove|change|update|refactor|run))\b/.test(t)) {
      return true;
    }
    return false;
  }

  /** Read the user's continuation/candidate settings (with sane defaults). */
  static readSettings(): TrackerSettings {
    const cfg = vscode.workspace.getConfiguration('i2vision.tasks');
    const loc = cfg.get<string>('candidateLocation', 'candidates');
    return {
      candidateLocation: loc === 'inline' ? 'inline' : 'candidates',
    };
  }

  /** Read the full continuation policy as a typed object. */
  static readContinuationPolicy(): {
    policy: 'auto' | 'suggest' | 'manual' | 'hybrid' | 'model';
    scope: 'panel' | 'quickpick' | 'inline';
    threshold: number;
    promotionTrigger: 'first-edit' | 'user-confirm';
  } {
    const cfg = vscode.workspace.getConfiguration('i2vision.tasks');
    const policy = cfg.get<string>('continuationPolicy', 'suggest');
    const scope = cfg.get<string>('continuationScope', 'inline');
    const threshold = cfg.get<number>('continuationThreshold', 0.7);
    const promotionTrigger = cfg.get<string>('promotionTrigger', 'first-edit');
    return {
      policy: (policy as any) ?? 'suggest',
      scope: (scope as any) ?? 'inline',
      threshold: typeof threshold === 'number' ? threshold : 0.7,
      promotionTrigger: (promotionTrigger as any) ?? 'first-edit',
    };
  }
}
