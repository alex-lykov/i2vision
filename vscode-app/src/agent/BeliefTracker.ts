/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * BeliefTracker - Maintains structured knowledge base and detects contradictions
 * 
 * Problem: Agent's plan.md becomes stale when new observations contradict initial assumptions.
 * The model reasons correctly but the system doesn't update the plan file.
 * 
 * Solution: Maintain a structured knowledge base separate from conversation history,
 * detect contradictions between new observations and existing beliefs, and trigger
 * plan updates when beliefs change.
 */

export interface Belief {
  /** Unique identifier for this belief */
  id: string;
  
  /** The factual claim (e.g., "thinkingComplete exists at line 130") */
  statement: string;
  
  /** Source of this belief (e.g., "search_files:thinkingComplete", "plan.md:assumption") */
  source: string;
  
  /** When this belief was added */
  timestamp: number;
  
  /** Confidence level (0-1) based on source reliability */
  confidence: number;
  
  /** Whether this belief has been contradicted */
  contradicted: boolean;
  
  /** If contradicted, which belief contradicts it */
  contradictedBy?: string;
  
  /** Related file paths */
  relatedFiles?: string[];
  
  /** Line numbers or locations in files */
  locations?: Array<{file: string; line: number}>;
}

export interface Contradiction {
  /** The new observation/belief */
  newBelief: Belief;
  
  /** The existing belief it contradicts */
  oldBelief: Belief;
  
  /** Explanation of the contradiction */
  explanation: string;
  
  /** Suggested resolution (which belief to keep) */
  resolution: 'keep_new' | 'keep_old' | 'merge' | 'needs_human_review';
  
  /** If merge, how to merge them */
  mergeStrategy?: string;
}

export interface PlanUpdate {
  /** Line number in plan.md to update */
  line: number;
  
  /** Current text at that line */
  oldText: string;
  
  /** Updated text */
  newText: string;
  
  /** Reason for the update */
  reason: string;
}

export interface BeliefAnalysisResult {
  /** New facts extracted from observation */
  newFacts: Belief[];
  
  /** Contradictions detected */
  contradictions: Contradiction[];
  
  /** Required plan updates */
  planUpdates: PlanUpdate[];
  
  /** Whether replanning is needed */
  needsReplanning: boolean;
  
  /** Whether the observation provided new knowledge (vs redundant exploration) */
  isRedundantExploration: boolean;
  
  /** Whether exploration is stalling (no new knowledge gained) */
  isStalling: boolean;
  
  /** Stalling explanation */
  stallingReason?: string;
}

export class BeliefTracker {
  private beliefs: Map<string, Belief> = new Map();
  private beliefCounter: number = 0;
  
  /**
   * Add a new belief to the knowledge base
   */
  addBelief(statement: string, source: string, confidence: number = 0.8, relatedFiles?: string[], locations?: Array<{file: string; line: number}>): string {
    const id = `belief_${++this.beliefCounter}`;
    const belief: Belief = {
      id,
      statement,
      source,
      timestamp: Date.now(),
      confidence,
      contradicted: false,
      relatedFiles,
      locations,
    };
    
    this.beliefs.set(id, belief);
    return id;
  }
  
  /**
   * Extract beliefs from tool execution results
   */
  extractBeliefsFromObservation(toolName: string, args: any, result: string): Belief[] {
    const beliefs: Belief[] = [];
    
    switch (toolName) {
      case 'search_files': {
        // Extract facts about what was found/not found
        const pattern = args.pattern || args.query;
        const hasResults = result.includes('Found') || (result.length > 0 && !result.includes('No files found'));
        
        if (hasResults) {
          // Extract file names and line numbers from search results
          const fileMatches = result.match(/([^\s:]+):(\d+):/g) || [];
          const locations = fileMatches.map(match => {
            const [_, file, line] = match.split(':');
            return {file: file.trim(), line: parseInt(line)};
          });
          
          const files = locations.map(loc => loc.file);
          beliefs.push({
            id: `belief_${++this.beliefCounter}`,
            statement: `${pattern} found in ${files.length} location(s)`,
            source: `search_files:${pattern}`,
            timestamp: Date.now(),
            confidence: 0.95,
            contradicted: false,
            relatedFiles: files,
            locations,
          });
        } else {
          beliefs.push({
            id: `belief_${++this.beliefCounter}`,
            statement: `${pattern} not found in searched directories`,
            source: `search_files:${pattern}`,
            timestamp: Date.now(),
            confidence: 0.7,
            contradicted: false,
          });
        }
        break;
      }
      
      case 'read_file': {
        const filePath = args.filePath || args.path;
        const lines = result.split('\n').length;
        beliefs.push({
          id: `belief_${++this.beliefCounter}`,
          statement: `File ${filePath} exists with ${lines} lines`,
          source: `read_file:${filePath}`,
          timestamp: Date.now(),
          confidence: 1.0,
          contradicted: false,
          relatedFiles: [filePath],
        });
        break;
      }
      
      case 'list_directory': {
        const dirPath = args.dirPath || args.path;
        const fileCount = (result.match(/\n/g) || []).length + 1;
        beliefs.push({
          id: `belief_${++this.beliefCounter}`,
          statement: `Directory ${dirPath} contains ${fileCount} file(s)`,
          source: `list_directory:${dirPath}`,
          timestamp: Date.now(),
          confidence: 1.0,
          contradicted: false,
        });
        break;
      }
      
      case 'run_build': {
        const succeeded = result.includes('BUILD SUCCESSFUL') || result.includes('Compilation successful') || !result.includes('error');
        beliefs.push({
          id: `belief_${++this.beliefCounter}`,
          statement: succeeded ? 'Build succeeded' : 'Build failed',
          source: 'run_build',
          timestamp: Date.now(),
          confidence: 1.0,
          contradicted: false,
        });
        break;
      }
    }
    
    return beliefs;
  }
  
  /**
   * Check if a new belief contradicts existing beliefs
   */
  checkContradictions(newBelief: Belief): Contradiction[] {
    const contradictions: Contradiction[] = [];
    
    for (const [id, oldBelief] of this.beliefs.entries()) {
      if (oldBelief.contradicted) continue; // Skip already contradicted beliefs
      
      const contradiction = this.detectContradiction(newBelief, oldBelief);
      if (contradiction) {
        contradictions.push(contradiction);
      }
    }
    
    return contradictions;
  }
  
  private detectContradiction(newBelief: Belief, oldBelief: Belief): Contradiction | null {
    const newLower = newBelief.statement.toLowerCase();
    const oldLower = oldBelief.statement.toLowerCase();
    
    // Direct contradiction patterns
    const contradictionPatterns = [
      {
        test: () => newLower.includes('found') && oldLower.includes('not found'),
        explanation: `New observation finds "${newBelief.statement}" but previous belief states "${oldBelief.statement}"`,
        resolution: 'keep_new' as const,
      },
      {
        test: () => newLower.includes('not found') && oldLower.includes('found'),
        explanation: `New observation states "${newBelief.statement}" but previous belief indicates "${oldBelief.statement}"`,
        resolution: 'needs_human_review' as const,
      },
      {
        test: () => newLower.includes('succeed') && oldLower.includes('fail'),
        explanation: `New result shows success but previous belief indicates failure`,
        resolution: 'keep_new' as const,
      },
      {
        test: () => newLower.includes('fail') && oldLower.includes('succeed'),
        explanation: `New result shows failure but previous belief indicates success`,
        resolution: 'keep_new' as const,
      },
      {
        test: () => {
          // Check for conflicting file existence
          const newFile = newBelief.relatedFiles?.[0];
          const oldFile = oldBelief.relatedFiles?.[0];
          return newFile === oldFile && 
                 (newLower.includes('exists') || newLower.includes('found')) &&
                 (oldLower.includes('not found') || oldLower.includes('missing'));
        },
        explanation: `Conflicting information about file existence: ${newBelief.relatedFiles?.[0]}`,
        resolution: 'keep_new' as const,
      },
    ];
    
    for (const pattern of contradictionPatterns) {
      if (pattern.test()) {
        return {
          newBelief,
          oldBelief,
          explanation: pattern.explanation,
          resolution: pattern.resolution,
        };
      }
    }
    
    return null;
  }
  
  /**
   * Mark a belief as contradicted
   */
  markContradicted(beliefId: string, contradictedBy: string): void {
    const belief = this.beliefs.get(beliefId);
    if (belief) {
      belief.contradicted = true;
      belief.contradictedBy = contradictedBy;
    }
  }
  
  /**
   * Generate plan updates based on contradictions
   */
  generatePlanUpdates(contradictions: Contradiction[], planContent: string): PlanUpdate[] {
    const updates: PlanUpdate[] = [];
    const lines = planContent.split('\n');
    
    for (const contradiction of contradictions) {
      if (contradiction.resolution === 'keep_new' || contradiction.resolution === 'merge') {
        // Find the line in plan.md that contains the old belief
        const oldLineIndex = lines.findIndex(line => 
          line.toLowerCase().includes(contradiction.oldBelief.statement.toLowerCase().split(' ').slice(0, 3).join(' '))
        );
        
        if (oldLineIndex !== -1) {
          updates.push({
            line: oldLineIndex + 1, // 1-indexed
            oldText: lines[oldLineIndex],
            newText: `✓ CORRECTED: ${contradiction.newBelief.statement} (was: "${contradiction.oldBelief.statement}")`,
            reason: contradiction.explanation,
          });
        }
      }
    }
    
    return updates;
  }
  
  /**
   * Analyze observation and return belief analysis result
   */
  analyzeObservation(toolName: string, args: any, result: string, planContent?: string): BeliefAnalysisResult {
    const newFacts = this.extractBeliefsFromObservation(toolName, args, result);
    const contradictions: Contradiction[] = [];
    
    // Check each new fact for contradictions
    for (const fact of newFacts) {
      const newContradictions = this.checkContradictions(fact);
      contradictions.push(...newContradictions);
      
      // Mark old beliefs as contradicted
      for (const contradiction of newContradictions) {
        this.markContradicted(contradiction.oldBelief.id, fact.id);
      }
    }
    
    // Add new facts to belief store
    for (const fact of newFacts) {
      this.beliefs.set(fact.id, fact);
    }
    
    // Generate plan updates if needed
    const planUpdates = planContent ? this.generatePlanUpdates(contradictions, planContent) : [];
    
    // Detect stalling: exploration tools returning no new knowledge
    const isExplorationTool = ['search_files', 'list_directory', 'read_file'].includes(toolName);
    const isStalling = isExplorationTool && newFacts.length === 0;
    const stallingReason = isStalling 
      ? `${toolName} returned no extractable facts - agent may be stuck in exploration loop` 
      : undefined;
    
    return {
      newFacts,
      contradictions,
      planUpdates,
      needsReplanning: contradictions.length > 0 || planUpdates.length > 0,
      isRedundantExploration: false,
      isStalling,
      stallingReason,
    };
  }
  
  /**
   * Get all active (non-contradicted) beliefs
   */
  getActiveBeliefs(): Belief[] {
    return Array.from(this.beliefs.values()).filter(b => !b.contradicted);
  }
  
  /**
   * Get beliefs about a specific file
   */
  getBeliefsAboutFile(filePath: string): Belief[] {
    return Array.from(this.beliefs.values()).filter(b => 
      !b.contradicted && b.relatedFiles?.includes(filePath)
    );
  }
  
  /**
   * Get summary of current knowledge state
   */
  getSummary(): {totalBeliefs: number; activeBeliefs: number; contradictedBeliefs: number} {
    const beliefs = Array.from(this.beliefs.values());
    return {
      totalBeliefs: beliefs.length,
      activeBeliefs: beliefs.filter(b => !b.contradicted).length,
      contradictedBeliefs: beliefs.filter(b => b.contradicted).length,
    };
  }
  
  /**
   * Clear all beliefs (for new session)
   */
  clear(): void {
    this.beliefs.clear();
    this.beliefCounter = 0;
  }
}
