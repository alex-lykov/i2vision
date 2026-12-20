import { ToolDefinition } from '../ToolTypes';
import { BinaryFileDetector } from '../../../tools/utils/BinaryFileDetector';
import * as vscode from 'vscode';
import { smartSearch, formatSmartSearchResults, type SmartSearchOptions } from '../../../searchProvider';

/**
 * File system tools for reading, writing, and exploring files
 */
const READ_FILE_DEFAULT_LINES = 200;
const READ_FILE_MAX_LINES = 2000;
/** Max chars per read_file result - sized to fit within tool result cap */
const READ_FILE_RESULT_CHARS = 8000;

export const fileTools: ToolDefinition[] = [
  {
    name: 'list_directory',
    description: 'List files in a directory',
    category: 'file',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path relative to workspace root' },
        recursive: { type: 'boolean', description: 'Search recursively (default: false)' }
      },
      required: ['path']
    },
    async handler(args, ctx) {
      const dirPath = ctx.resolvePath(args.path);
      const recursive = args.recursive === true;
      
      // Debug logging for path resolution
      ctx.log(`list_directory: args.path="${args.path}" → resolved="${dirPath}", recursive=${recursive}`);

      try {
        const files = await ctx.listFiles(dirPath, recursive);

        ctx.log(`list_directory result: ${files.length} files found`);

        if (files.length === 0) {
          const exists = await ctx.fileExists(dirPath);
          ctx.log(`list_directory: directory exists=${exists}`);
          return {
            result: exists
              ? 'This directory is empty.'
              : `DIRECTORY_NOT_FOUND: '${args.path}' does not exist.`
          };
        }

        return { result: files.join('\n') };
      } catch (error: any) {
        ctx.log(`list_directory error: ${error.message}`);
        if (error.code === 'ENOENT') {
          return { result: `DIRECTORY_NOT_FOUND: '${args.path}' does not exist.` };
        }
        throw error;
      }
    }
  },
  
  {
    name: 'read_file',
    description: 'Read contents of a file. Output includes line numbers (1-based) for precise targeting with apply_edits. Supports optional offset (1-based line number) and limit (max lines) for reading partial content. IMPORTANT: File content is cached during a session - if you read a file and the content is unchanged, you will get the same numbered output without a disk re-read. To read the rest of a large file, call with offset=<last shown line + 1> (the result tells you the next offset to use).',
    category: 'file',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root' },
        offset: { type: 'number', description: 'Optional: 1-based line number to start reading from' },
        limit: { type: 'number', description: 'Optional: Maximum number of lines to read' }
      },
      required: ['path']
    },
    async handler(args, ctx) {
      const filePath = ctx.resolvePath(args.path);
      const offset = typeof args.offset === 'number' ? args.offset : undefined;
      const limit = typeof args.limit === 'number' ? args.limit : undefined;

      try {
        // Quick check: if it's a known binary extension, skip reading
        if (BinaryFileDetector.isLikelyBinaryByExtension(filePath)) {
          ctx.log(`read_file: Skipping binary file (by extension): ${filePath}`);
          return {
            result: `BINARY_FILE_DETECTED: '${args.path}' appears to be a binary file (${filePath.split('.').pop()}). Use content_b64 parameter to read binary content, or skip if not relevant.`
          };
        }

        // Full binary detection for unknown extensions
        const isBinary = await BinaryFileDetector.isBinaryFile(filePath);
        if (isBinary) {
          ctx.log(`read_file: Skipping binary file (by content): ${filePath}`);
          return {
            result: `BINARY_FILE_DETECTED: '${args.path}' appears to be a binary file. Use content_b64 parameter to read binary content, or skip if not relevant.`
          };
        }

        let content = await ctx.readFile(filePath);

        if (!content || content.trim() === '') {
          return { result: 'The file exists but is empty.' };
        }

        // Apply offset/limit if specified
        let lines = content.split('\n');
        // A trailing newline yields a phantom empty final element; drop it so
        // totalLines reflects the real line count and we don't emit a bogus
        // empty numbered line at EOF.
        if (lines.length > 1 && lines[lines.length - 1] === '') {
          lines = lines.slice(0, -1);
        }
        const totalLines = lines.length;
        const startIdx = offset !== undefined ? Math.max(0, offset - 1) : 0;
        const requested = limit !== undefined && limit > 0 ? limit : READ_FILE_DEFAULT_LINES;
        const cap = Math.min(requested, READ_FILE_MAX_LINES);
        const endIdx = Math.min(startIdx + cap, totalLines);
        const sliced = lines.slice(startIdx, endIdx);

        // Add line numbers (1-based) for precise edit targeting
        const maxLineNum = startIdx + sliced.length;
        const padWidth = String(maxLineNum).length;
        const numberedLines = sliced.map((line, i) => {
          const lineNum = startIdx + i + 1;
          return `${String(lineNum).padStart(padWidth)} | ${line}`;
        });

        let body = numberedLines.join('\n');

        // Track exactly how many numbered lines survive the char budget so
        // the truncation footer/offset math is accurate (no re-splitting).
        let emittedLines = sliced.length;

        // Character-level cap: cut at the last newline within budget so a
        // line is never split from its number. Result is exactly READ_FILE_RESULT_CHARS
        // with a continuation hint, so the model can request the next region precisely.
        let charTruncated = false;
        if (body.length > READ_FILE_RESULT_CHARS) {
          const cut = body.lastIndexOf('\n', READ_FILE_RESULT_CHARS);
          body = body.slice(0, cut === -1 ? READ_FILE_RESULT_CHARS : cut);
          charTruncated = true;
          // Number of complete numbered lines kept == count of '\n' + 1.
          emittedLines = body.split('\n').length;
        }

        // Last source line actually shown (1-based, inclusive).
        const shownEnd = startIdx + emittedLines;

        if (shownEnd >= totalLines && !charTruncated) {
          return { result: body };
        }

        return {
          result:
            `${body}\n\n` +
            `[... truncated: showing lines ${startIdx + 1}-${shownEnd} of ${totalLines} ` +
            `(${totalLines - shownEnd} more). Call read_file with offset=${shownEnd + 1} to continue.]`
        };
      } catch (error: any) {
        if (error.code === 'ENOENT') {
          return { result: 'FILE_NOT_FOUND' };
        }
        throw error;
      }
    }
  },
  
  {
    name: 'write_file',
    description: 'Write content to a file. Use for large changes, new files, or when apply_edits would need more than 50 edits.',
    category: 'file',
    isReadOnly: false,
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root' },
        content: { type: 'string', description: 'Full file content to write' },
        content_b64: { type: 'string', description: 'Base64-encoded file content (avoids JSON escaping issues with angle brackets and special characters)' }
      },
      required: ['path']
    },
    async handler(args, ctx) {
      const filePath = ctx.resolvePath(args.path);

      // Resolve content: prefer explicit `content` (including empty string,
      // which is a valid request to write/truncate to an empty file). Only
      // fall back to `content_b64` when `content` is entirely absent.
      let content: string;
      if (typeof args.content === 'string') {
        content = args.content;
      } else if (typeof args.content_b64 === 'string') {
        // Reject malformed base64 instead of silently decoding garbage.
        const b64 = args.content_b64.replace(/\s+/g, '');
        if (b64.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(b64)) {
          return { result: '', error: 'Invalid content_b64: not valid base64 encoding' };
        }
        content = Buffer.from(b64, 'base64').toString('utf-8');
      } else {
        return { result: '', error: 'Either "content" or "content_b64" is required' };
      }
      
      // Snapshot before edit
      if (!ctx.fileSnapshots.has(filePath)) {
        try {
          const original = await ctx.readFile(filePath);
          ctx.fileSnapshots.set(filePath, original);
          ctx.log(`Snapshot saved: ${filePath} (${original.length} chars)`);
        } catch {
          // New file - no snapshot needed
          ctx.log(`New file: ${filePath}`);
        }
      }
      
      await ctx.writeFile(filePath, content);
      
      return { 
        result: `Successfully wrote ${content.length} characters to ${filePath}` 
      };
    }
  },
  
  {
    name: 'search_files',
    description: 'Search for files by name AND content. Returns each matching file with line numbers, match snippets, and match counts. TIP: Once you see the line numbers and snippets, you can use apply_edits directly without re-reading the file.',
    category: 'file',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search for' },
        path: { type: 'string', description: 'Directory to search in (optional)' }
      },
      required: ['pattern']
    },
    async handler(args, ctx) {
      const pattern = args.pattern || args.query;
      if (!pattern || typeof pattern !== 'string') {
        return {
          result: 'Error: search_files requires a "pattern" parameter (string). Usage: search_files({"pattern":"regex_to_search","path":"optional_dir"})',
          error: 'INVALID_ARGS'
        };
      }
      const searchPath = args.path ? ctx.resolvePath(args.path) : undefined;
      
      const results = await ctx.searchFiles(pattern, searchPath);
      
      if (results.length === 0) {
        return { 
          result: `No files found matching pattern "${pattern}". Try a different search term or use list_directory to explore.`, 
          error: 'NO_RESULTS' 
        };
      }
      
      // TOKEN-EFFICIENT: Limit results to prevent context overflow
      const MAX_RESULTS = 50; // Show up to 50 files; agent can trade tokens for line numbers
      const MAX_SNIPPETS_PER_FILE = 8; // Show all match line numbers per file
      const MAX_SNIPPET_LENGTH = 140; // Truncate at word boundary, stays visible longer

      // Truncate text at a word boundary within maxLen chars
      const truncateAtWordBoundary = (text: string, maxLen: number): string => {
        if (text.length <= maxLen) return text;
        const cut = text.substring(0, maxLen);
        const lastSpace = cut.lastIndexOf(' ');
        if (lastSpace > 0) {
          return cut.substring(0, lastSpace).replace(/\s+$/, '') + '...';
        }
        return text.substring(0, maxLen - 1) + '...';
      };

      // Format detailed results with line numbers and snippets
      const formatResult = (result: any): string => {
        const rawPath = typeof result.path === 'string' ? result.path : String(result.path ?? '(unknown)');
        const relativePath = rawPath.replace(ctx.workspaceRoot, '').replace(/^[/\\]/, '');
        let output = `📄 ${relativePath}`;
        if (result.matchedByName) {
          output += ' (name match)';
        } else {
          output += ` — ${result.matchCount} match(es)`;
        }

        if (result.matches && result.matches.length > 0 && !result.matchedByName) {
          const snippetCount = Math.min(result.matches.length, MAX_SNIPPETS_PER_FILE);
          for (let i = 0; i < snippetCount; i++) {
            const match = result.matches[i];
            // `text` is not guaranteed (name-only or column-only matches);
            // guard so the formatter never throws on undefined.
            const text = typeof match?.text === 'string' ? match.text : '';
            const truncatedText = truncateAtWordBoundary(text, MAX_SNIPPET_LENGTH);
            output += `\n  L${match?.line ?? '?'}: ${truncatedText}`;
          }
          if (result.matches.length > MAX_SNIPPETS_PER_FILE) {
            const remaining = result.matches.slice(MAX_SNIPPETS_PER_FILE).map((m: any) => `L${m?.line ?? '?'}`).join(', ');
            output += `\n  more lines: ${remaining}`;
          }
        }
        return output;
      };

      const displayedCount = Math.min(results.length, MAX_RESULTS);
      const formatted = results.slice(0, MAX_RESULTS).map(formatResult);

      return {
        result: `Found ${results.length} file(s):\n\n${formatted.join('\n\n')}\n\n💡 TIP: Use apply_edits on the line numbers shown, or read_file with offset for more context.`
      };
    }
  },
  
  {
    name: 'get_file_context',
    description: 'Get context for a specific file (classes, functions, imports)',
    category: 'file',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root' }
      },
      required: ['path']
    },
    async handler(args, ctx) {
      const filePath = ctx.resolvePath(args.path);
      
      try {
        const stat = await ctx.fileExists(filePath);
        if (!stat) {
          return { result: '', error: 'FILE_NOT_FOUND' };
        }
      } catch (e: any) {}
      
      const context = await ctx.getFileContext(filePath);
      return { result: JSON.stringify(context, null, 2) };
    }
  },
  
  {
    name: 'revert_file',
    description: 'Revert a file to its original state before edits were made. Use this to undo changes that caused build failures.',
    category: 'file',
    isReadOnly: false,
    requiresConfirmation: true,
    confirmationMessage: 'This will undo all changes made to this file in the current session.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path relative to workspace root to revert' }
      },
      required: ['path']
    },
    async handler(args, ctx) {
      const filePath = ctx.resolvePath(args.path);
      const original = ctx.fileSnapshots.get(filePath);
      
      if (!original) {
        return { 
          result: '', 
          error: `No snapshot available for ${args.path}. It may not have been edited in this session.` 
        };
      }
      
      await ctx.writeFile(filePath, original);
      ctx.fileSnapshots.delete(filePath);
      ctx.log(`Reverted: ${filePath}`);
      
      return { 
        result: `Reverted ${args.path} to original state (${original.length} chars).` 
      };
    }
  },
  
  {
    name: 'revert_all',
    description: 'Revert ALL modified files to their original state. Use this to undo all changes in the current session.',
    category: 'file',
    isReadOnly: false,
    requiresConfirmation: true,
    confirmationMessage: 'This will undo ALL changes made in the current session.',
    parameters: {
      type: 'object',
      properties: {},
      required: []
    },
    async handler(args, ctx) {
      let count = 0;
      const paths: string[] = [];
      
      for (const [filePath, original] of ctx.fileSnapshots) {
        await ctx.writeFile(filePath, original);
        paths.push(filePath);
        count++;
      }
      
      ctx.fileSnapshots.clear();
      ctx.log(`Reverted all: ${count} files`);
      
      return { 
        result: count > 0 
          ? `Reverted ${count} file(s) to original state:\n${paths.map(p => `  - ${p}`).join('\n')}`
          : 'No files were modified in this session.' 
      };
    }
  },
  
  {
    name: 'list_snapshots',
    description: 'List all files that have been modified and can be reverted.',
    category: 'file',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {},
      required: []
    },
    async handler(args, ctx) {
      if (ctx.fileSnapshots.size === 0) {
        return { result: 'No files have been modified in this session.' };
      }
      
      const files = Array.from(ctx.fileSnapshots.keys());
      return { 
        result: `Modified files (${files.length}):\n${files.map(f => `  - ${f}`).join('\n')}` 
      };
    }
  },
  
  // @stage:search-provider
  {
    name: 'smart_search',
    description: 'Search Everywhere across the workspace: symbols (language-server index), text occurrences (VS Code search index) and file names. Returns ranked, token-efficient results with real 1-based line numbers for direct editing. Prefer this over search_files.',
    category: 'search',
    isReadOnly: true,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (symbol name, text pattern, or filename)' },
        category: {
          type: 'string',
          enum: ['all', 'symbols', 'files', 'text'],
          description: 'Which part to search (default: all)'
        },
        kind: { type: 'string', description: 'Symbol kind filter, e.g. Class, Method, Field (symbols only)' },
        limit: { type: 'number', description: 'Max results to return (default: 15)' },
        budget: { type: 'number', description: 'Token budget for results (default: 2000)' },
        include: { type: 'array', items: { type: 'string' }, description: 'Glob patterns to include (e.g., ["**/*.ts"])' },
        exclude: { type: 'array', items: { type: 'string' }, description: 'Glob patterns to exclude (e.g., ["**/node_modules/**"])' },
        isRegex: { type: 'boolean', description: 'Treat query as a regex for text search (default: false; literal otherwise)' },
        isWordMatch: { type: 'boolean', description: 'Match whole words only in text search (default: false)' },
        caseSensitive: { type: 'boolean', description: 'Case-sensitive matching (default: false)' }
      },
      required: ['query']
    },
    async handler(args, ctx) {
      const query = args.query;
      if (!query || typeof query !== 'string') {
        return {
          result: 'Error: smart_search requires a "query" parameter (string). Usage: smart_search({"query":"ClassName","limit":10})',
          error: 'INVALID_ARGS'
        };
      }

      try {
        const options: SmartSearchOptions = {
          category: args.category,
          kind: args.kind,
          limit: args.limit || 15,
          budget: args.budget || 2000,
          include: args.include,
          exclude: args.exclude,
          isRegex: args.isRegex === true,
          isWordMatch: args.isWordMatch === true,
          caseSensitive: args.caseSensitive === true
        };

        const response = await smartSearch(query, options, (msg: string) => ctx.log(msg));
        const formatted = formatSmartSearchResults(response);

        return {
          result: formatted
        };
      } catch (err: any) {
        if (err?.name === 'InvalidRegexError') {
          return {
            result: `Error: ${err.message}. Re-run without isRegex, or fix the pattern.`,
            error: 'INVALID_REGEX'
          };
        }
        return {
          result: '',
          error: `Smart search failed: ${err.message}`
        };
      }
    }
  }
];
