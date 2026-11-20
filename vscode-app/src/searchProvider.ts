/**
 * Smart file search provider using VS Code's built-in indexing and symbol providers.
 *
 * Provides three primitives:
 * - searchSymbols: workspace symbol search (high priority)
 * - searchText: text-in-files search via regex pattern matching
 * - searchFiles: fuzzy path matching via findFiles
 *
 * Includes ranking, token-compression, and LRU caching.
 *
 * @stage:search-provider
 */

import * as vscode from 'vscode';
import { SearchResult, SearchMatch } from './cliIntegration';

// @anchor:search-result-types
export interface SymbolSearchResult {
  name: string;
  kind: vscode.SymbolKind;
  file: string;
  line: number;
  container?: string;
}

export interface TextSearchResult {
  file: string;
  line: number;
  text: string;
  snippet?: string;
}

export interface FileSearchResult {
  file: string;
  score: number; // fuzzy match score (0-1)
}

export interface RankedSearchResult {
  type: 'symbol' | 'text' | 'file';
  file: string;
  line?: number;
  text?: string;
  snippet?: string;
  name?: string;
  kind?: string;
  container?: string;
  score: number; // normalized 0-1
}

export interface SmartSearchOptions {
  limit?: number;           // max results to return
  budget?: number;          // approximate token budget
  include?: string[];       // glob patterns to include
  exclude?: string[];       // glob patterns to exclude
  isRegex?: boolean;        // treat pattern as regex for text search
  kind?: vscode.SymbolKind; // filter symbols by kind
}

export interface SmartSearchResponse {
  results: RankedSearchResult[];
  truncated: boolean;
  narrowingHint?: string;
  totalFound: number;
}

// @anchor:lru-cache
class LRUCache<K, V> {
  private cache = new Map<K, V>();
  private readonly maxSize: number;

  constructor(maxSize: number = 100) {
    this.maxSize = maxSize;
  }

  get(key: K): V | undefined {
    const value = this.cache.get(key);
    if (value !== undefined) {
      // Move to end (most recently used)
      this.cache.delete(key);
      this.cache.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      // Delete oldest entry
      const firstKey = this.cache.keys().next().value;
      if (firstKey !== undefined) {
        this.cache.delete(firstKey);
      }
    }
    this.cache.set(key, value);
  }

  invalidate(predicate?: (key: K) => boolean): void {
    if (!predicate) {
      this.cache.clear();
    } else {
      for (const key of this.cache.keys()) {
        if (predicate(key)) {
          this.cache.delete(key);
        }
      }
    }
  }
}

// @anchor:workspace-version-tracker
let lastWorkspaceVersion = 0;
const cache = new LRUCache<string, any>(100);

function getCacheKey(provider: string, query: string): string {
  return `${provider}:${query}:${lastWorkspaceVersion}`;
}

function updateWorkspaceVersion(): void {
  lastWorkspaceVersion++;
  cache.invalidate();
}

// Debounced invalidation on file save
let invalidationTimer: NodeJS.Timeout | null = null;
function scheduleInvalidation(): void {
  if (invalidationTimer) {
    clearTimeout(invalidationTimer);
  }
  invalidationTimer = setTimeout(() => {
    updateWorkspaceVersion();
    invalidationTimer = null;
  }, 1000);
}

/**
 * Initialize cache invalidation listeners.
 * Call once during extension activation.
 */
export function initializeSearchProvider(context: vscode.ExtensionContext): void {
  // Invalidate on file save
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument(() => {
      scheduleInvalidation();
    })
  );

  // Invalidate on folder change
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      updateWorkspaceVersion();
    })
  );
}

/**
 * Search for symbols across the workspace using VS Code's symbol provider.
 * High priority results (symbols like classes, functions, methods).
 *
 * @param query - symbol name or partial name
 * @param kind - optional symbol kind filter
 * @param limit - max results to return
 */
export async function searchSymbols(
  query: string,
  kind?: vscode.SymbolKind,
  limit: number = 20
): Promise<SymbolSearchResult[]> {
  const cacheKey = getCacheKey('symbols', `${query}:${kind || 'all'}`);
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached as SymbolSearchResult[];
  }

  try {
    const symbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
      'vscode.executeWorkspaceSymbolProvider',
      query
    );

    if (!symbols || symbols.length === 0) {
      return [];
    }

    let filtered = symbols;
    if (kind !== undefined) {
      filtered = symbols.filter(s => s.kind === kind);
    }

    const results: SymbolSearchResult[] = filtered.slice(0, limit).map(sym => ({
      name: sym.name,
      kind: sym.kind,
      file: sym.location.uri.fsPath,
      line: sym.location.range.start.line + 1, // 1-indexed
      container: sym.containerName || undefined
    }));

    cache.set(cacheKey, results);
    return results;
  } catch (err) {
    console.error('Symbol search failed:', err);
    return [];
  }
}

/**
 * Search for text patterns in files using regex matching.
 * Medium priority results (content matches).
 * Uses VS Code's findFiles to get file list, then applies regex.
 *
 * @param pattern - search pattern (regex or literal)
 * @param options - search options
 */
export async function searchText(
  pattern: string,
  options: {
    isRegex?: boolean;
    include?: string[];
    exclude?: string[];
    limit?: number;
  } = {}
): Promise<TextSearchResult[]> {
  const cacheKey = getCacheKey('text', `${pattern}:${JSON.stringify(options)}`);
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached as TextSearchResult[];
  }

  try {
    const includePattern = options.include?.join(',') || '**/*';
    const excludePattern = options.exclude?.join(',') || '';

    // Build glob pattern for file filtering
    const globPattern = includePattern;
    const excludeGlobs = excludePattern ? excludePattern.split(',') : [];

    // Use VS Code's findFiles to get candidate files
    const uris = await vscode.workspace.findFiles(
      globPattern,
      excludeGlobs.length > 0 ? `{${excludeGlobs.join(',')}}` : undefined,
      100 // Limit file scan
    );

    const results: TextSearchResult[] = [];
    const limit = options.limit || 50;
    const regex = new RegExp(pattern, options.isRegex ? undefined : 'i');

    // Read and search each file
    for (const uri of uris) {
      if (results.length >= limit) break;

      try {
        const document = await vscode.workspace.openTextDocument(uri);
        const text = document.getText();
        const lines = text.split('\n');

        for (let i = 0; i < lines.length && results.length < limit; i++) {
          if (regex.test(lines[i])) {
            const lineNum = i + 1; // 1-indexed
            const trimmedLine = lines[i].trim();

            // Extract snippet with context
            const startIdx = Math.max(0, i - 1);
            const endIdx = Math.min(lines.length, i + 2);
            const snippet = lines.slice(startIdx, endIdx).join('\n');

            results.push({
              file: uri.fsPath,
              line: lineNum,
              text: trimmedLine,
              snippet: snippet
            });
          }
        }
      } catch {
        // Skip files that can't be read (binary, etc.)
        continue;
      }
    }

    cache.set(cacheKey, results);
    return results;
  } catch (err) {
    console.error('Text search failed:', err);
    return [];
  }
}

/**
 * Search for files by fuzzy path matching using VS Code's findFiles.
 * Low priority results (filename matches only).
 *
 * @param query - fuzzy filename pattern
 * @param limit - max results to return
 */
export async function searchFiles(
  query: string,
  limit: number = 30
): Promise<FileSearchResult[]> {
  const cacheKey = getCacheKey('files', query);
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached as FileSearchResult[];
  }

  try {
    // Convert fuzzy query to glob pattern
    const globPattern = `**/*${query}*`;

    const uris = await vscode.workspace.findFiles(globPattern, '**/{node_modules,.git,build,dist,out,bin,target,.gradle,.idea}/**', limit);

    const results: FileSearchResult[] = uris.map(uri => {
      const filePath = uri.fsPath;
      const fileName = filePath.split(/[/\\]/).pop() || '';

      // Simple fuzzy scoring: exact match > starts with > contains
      let score = 0;
      const lowerQuery = query.toLowerCase();
      const lowerFileName = fileName.toLowerCase();

      if (lowerFileName === lowerQuery) {
        score = 1.0;
      } else if (lowerFileName.startsWith(lowerQuery)) {
        score = 0.8;
      } else if (lowerFileName.includes(lowerQuery)) {
        score = 0.6;
      } else {
        score = 0.4;
      }

      return {
        file: filePath,
        score
      };
    });

    // Sort by score descending
    results.sort((a, b) => b.score - a.score);

    cache.set(cacheKey, results);
    return results;
  } catch (err) {
    console.error('File search failed:', err);
    return [];
  }
}

/**
 * Merge and rank results from multiple search sources.
 * Priority: symbols (high) > text (medium) > files (low)
 * Deduplicates by file path.
 *
 * @param symbols - symbol search results
 * @param texts - text search results
 * @param files - file search results
 * @param limit - max total results
 */
export function mergeAndRank(
  symbols: SymbolSearchResult[],
  texts: TextSearchResult[],
  files: FileSearchResult[],
  limit: number = 15
): RankedSearchResult[] {
  const seen = new Set<string>();
  const ranked: RankedSearchResult[] = [];

  // Add symbols (highest priority, score 0.9-1.0)
  for (const sym of symbols) {
    if (ranked.length >= limit) break;
    const key = `${sym.file}:${sym.line}`;
    if (seen.has(key)) continue;
    seen.add(key);

    ranked.push({
      type: 'symbol',
      file: sym.file,
      line: sym.line,
      name: sym.name,
      kind: vscode.SymbolKind[sym.kind],
      container: sym.container,
      score: 0.95
    });
  }

  // Add text results (medium priority, score 0.7-0.85)
  for (const txt of texts) {
    if (ranked.length >= limit) break;
    const key = `${txt.file}:${txt.line}`;
    if (seen.has(key)) continue;
    seen.add(key);

    ranked.push({
      type: 'text',
      file: txt.file,
      line: txt.line,
      text: txt.text,
      snippet: txt.snippet,
      score: 0.8
    });
  }

  // Add file results (lowest priority, score 0.5-0.65)
  for (const file of files) {
    if (ranked.length >= limit) break;
    if (seen.has(file.file)) continue;
    seen.add(file.file);

    ranked.push({
      type: 'file',
      file: file.file,
      score: file.score * 0.65
    });
  }

  return ranked;
}

/**
 * Estimate token count for a result (rough approximation).
 * ~4 chars per token for English text.
 */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Compress results to fit within token budget.
 * Groups by file, limits snippets, truncates long lines.
 *
 * @param results - ranked results
 * @param budget - approximate token budget
 * @param maxSnippetsPerFile - max snippets to show per file
 * @param maxSnippetLength - max characters per snippet
 */
export function compressResults(
  results: RankedSearchResult[],
  budget: number = 2000,
  maxSnippetsPerFile: number = 3,
  maxSnippetLength: number = 120
): { compressed: RankedSearchResult[]; truncated: boolean; narrowingHint?: string } {
  // Group by file
  const byFile = new Map<string, RankedSearchResult[]>();
  for (const result of results) {
    const existing = byFile.get(result.file) || [];
    existing.push(result);
    byFile.set(result.file, existing);
  }

  const compressed: RankedSearchResult[] = [];
  let totalTokens = 0;
  let truncated = false;

  for (const [file, fileResults] of byFile.entries()) {
    if (totalTokens >= budget) {
      truncated = true;
      break;
    }

    // Limit snippets per file
    const limited = fileResults.slice(0, maxSnippetsPerFile);

    for (const result of limited) {
      // Truncate long text/snippets
      if (result.text && result.text.length > maxSnippetLength) {
        result.text = result.text.substring(0, maxSnippetLength) + '...';
      }
      if (result.snippet && result.snippet.length > maxSnippetLength) {
        result.snippet = result.snippet.substring(0, maxSnippetLength) + '...';
      }

      // Estimate tokens for this result
      const textToCount = [result.text, result.snippet, result.name].filter(Boolean).join(' ');
      const tokens = estimateTokens(textToCount) + 20; // overhead for formatting

      if (totalTokens + tokens > budget) {
        truncated = true;
        break;
      }

      compressed.push(result);
      totalTokens += tokens;
    }

    if (truncated) break;
  }

  const narrowingHint = truncated
    ? 'Too many results. Try a more specific search term or add filters.'
    : undefined;

  return { compressed, truncated, narrowingHint };
}

/**
 * Main smart search function that combines all primitives.
 *
 * @param query - search query
 * @param options - search options
 * @returns compressed, ranked results
 */
export async function smartSearch(
  query: string,
  options: SmartSearchOptions = {}
): Promise<SmartSearchResponse> {
  const limit = options.limit || 15;
  const budget = options.budget || 2000;

  // Run searches in parallel
  const [symbols, texts, files] = await Promise.all([
    searchSymbols(query, options.kind, Math.ceil(limit * 0.4)),
    searchText(query, {
      isRegex: options.isRegex,
      include: options.include,
      exclude: options.exclude,
      limit: Math.ceil(limit * 0.4)
    }),
    searchFiles(query, Math.ceil(limit * 0.2))
  ]);

  // Merge and rank
  const merged = mergeAndRank(symbols, texts, files, limit * 2);

  // Compress to fit budget
  const { compressed, truncated, narrowingHint } = compressResults(
    merged,
    budget,
    3,
    120
  );

  return {
    results: compressed,
    truncated,
    narrowingHint,
    totalFound: symbols.length + texts.length + files.length
  };
}

/**
 * Format smart search results for display to the agent.
 * Token-efficient format with line numbers for apply_edits.
 */
export function formatSmartSearchResults(response: SmartSearchResponse): string {
  if (response.results.length === 0) {
    return 'No results found. Try a different search term.';
  }

  const lines: string[] = [];
  lines.push(`Found ${response.totalFound} total matches. Showing ${response.results.length}:\n`);

  // Group by file for compact display
  const byFile = new Map<string, RankedSearchResult[]>();
  for (const result of response.results) {
    const existing = byFile.get(result.file) || [];
    existing.push(result);
    byFile.set(result.file, existing);
  }

  for (const [file, fileResults] of byFile.entries()) {
    const relativePath = file.replace(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '', '').replace(/^[/\\]/, '');
    lines.push(`📄 ${relativePath}`);

    for (const result of fileResults) {
      if (result.type === 'symbol') {
        lines.push(`  🔷 ${result.kind}: ${result.name}${result.container ? ` in ${result.container}` : ''} (L${result.line})`);
      } else if (result.type === 'text') {
        lines.push(`  L${result.line}: ${result.text || result.snippet || '(match)'}`);
      } else if (result.type === 'file') {
        lines.push(`  📁 filename match`);
      }
    }
    lines.push('');
  }

  if (response.truncated && response.narrowingHint) {
    lines.push(`\n⚠️ ${response.narrowingHint}`);
  }

  lines.push('\n💡 TIP: Use apply_edits on the line numbers shown, or read_file with offset for more context.');

  return lines.join('\n');
}
