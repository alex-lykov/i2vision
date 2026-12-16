/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * AgentStateMachine Tests
 * 
 * Comprehensive test suite for the AgentStateMachine class
 * Uses Mocha/Chai test framework
 */

import * as assert from 'assert';
import {
  AgentStateMachine,
  AgentState,
  AgentEvent,
} from '../../agent/AgentStateMachine';
import { TRANSITIONS } from '../../agent/AgentStateMachine';
import { validateTransitions } from '../../agent/AgentStateMachine.validation';

/** Every non-terminal state the bridge can be in. */
const NON_TERMINAL_STATES: AgentState[] = [
  AgentState.IDLE,
  AgentState.INTENT,
  AgentState.EXPLORING,
  AgentState.REASONING,
  AgentState.PLANNING,
  AgentState.ACTION,
  AgentState.PLAN,
  AgentState.CONSTRAINTS,
  AgentState.SEQUENCE,
  AgentState.EXECUTE,
  AgentState.VERIFY,
  AgentState.BELIEF_REVISION,
  AgentState.PAUSED,
];

suite('AgentStateMachine', () => {
  let stateMachine: AgentStateMachine;

  setup(() => {
    stateMachine = new AgentStateMachine();
  });

  suite('Initialization', () => {
    test('should start in IDLE state', () => {
      assert.strictEqual(stateMachine.state, AgentState.IDLE);
    });

    test('should have initial context', () => {
      const context = stateMachine.context;
      assert.strictEqual(context.iteration, 0);
      assert.strictEqual(context.consecutiveEdits, 0);
      assert.strictEqual(context.consecutivePlans, 0);
      assert.strictEqual(context.buildFailures, 0);
      assert.deepStrictEqual(context.pendingFixes, []);
      assert.strictEqual(context.intentType, 'default');
    });

    test('should reset to initial state', () => {
      // Move to different state
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      
      assert.notStrictEqual(stateMachine.state, AgentState.IDLE);
      
      // Reset
      stateMachine.reset();
      
      assert.strictEqual(stateMachine.state, AgentState.IDLE);
      assert.strictEqual(stateMachine.context.iteration, 0);
    });
  });

  suite('Intent Classification', () => {
    test('should classify explore intent', () => {
      const intent = stateMachine.classifyIntent('explain how this code works');
      assert.strictEqual(intent, 'explore');
    });

    test('should classify create intent', () => {
      const intent = stateMachine.classifyIntent('write a new function to handle users');
      assert.strictEqual(intent, 'create');
    });

    test('should classify debug intent', () => {
      const intent = stateMachine.classifyIntent('fix the bug in UserService');
      assert.strictEqual(intent, 'debug');
    });

    test('should classify refactor intent', () => {
      const intent = stateMachine.classifyIntent('refactor this method to be more readable');
      assert.strictEqual(intent, 'refactor');
    });

    test('should classify test intent', () => {
      const intent = stateMachine.classifyIntent('write unit tests for the API');
      assert.strictEqual(intent, 'test');
    });

    test('should classify run intent', () => {
      const intent = stateMachine.classifyIntent('run the backend server');
      assert.strictEqual(intent, 'run');
    });

    test('should default to default intent', () => {
      const intent = stateMachine.classifyIntent('hello');
      assert.strictEqual(intent, 'default');
    });
  });

  suite('LLM Response Classification', () => {
    test('should classify tool calls', () => {
      const event = stateMachine.classifyLLMResponse('Some text', true, stateMachine.context);
      assert.strictEqual(event, AgentEvent.TOOL_CALLS_RECEIVED);
    });

    test('should classify plan-only responses', () => {
      const event = stateMachine.classifyLLMResponse(
        'I will first read the file to understand the structure',
        false,
        stateMachine.context
      );
      assert.strictEqual(event, AgentEvent.PLAN_ONLY);
    });

    test('should classify natural text responses', () => {
      const event = stateMachine.classifyLLMResponse(
        'The code structure follows a typical MVC pattern with controllers handling HTTP requests...',
        false,
        stateMachine.context
      );
      assert.strictEqual(event, AgentEvent.TEXT_ONLY);
    });
  });

  suite('Tool Result Classification', () => {
    test('should classify build success', () => {
      const { event } = stateMachine.classifyToolResult(
        'run_build',
        '✅ BUILD SUCCESSFUL',
        undefined
      );
      assert.strictEqual(event, AgentEvent.BUILD_SUCCESS);
    });

    test('should classify build failure', () => {
      const { event } = stateMachine.classifyToolResult(
        'run_build',
        '❌ BUILD FAILED',
        undefined
      );
      assert.strictEqual(event, AgentEvent.BUILD_FAILURE);
    });

    test('should classify edit success', () => {
      const { event } = stateMachine.classifyToolResult(
        'apply_edits',
        '✅ Applied 3 edits to UserService.kt',
        undefined
      );
      assert.strictEqual(event, AgentEvent.EDIT_SUCCESS);
    });

    test('should classify edit failure', () => {
      const { event } = stateMachine.classifyToolResult(
        'apply_edits',
        '❌ No edits applied',
        'Search text not found'
      );
      assert.strictEqual(event, AgentEvent.EDIT_FAILURE);
    });

    test('should classify write success', () => {
      const { event } = stateMachine.classifyToolResult(
        'write_file',
        'Successfully wrote 1500 characters',
        undefined
      );
      assert.strictEqual(event, AgentEvent.WRITE_SUCCESS);
    });

    test('should default to TOOLS_EXECUTED', () => {
      const { event } = stateMachine.classifyToolResult(
        'read_file',
        'File content...',
        undefined
      );
      assert.strictEqual(event, AgentEvent.TOOLS_EXECUTED);
    });
  });

  suite('State Transitions - Happy Path', () => {
    test('should transition through complete active flow', () => {
      // IDLE → INTENT
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      assert.strictEqual(stateMachine.state, AgentState.INTENT);

      // INTENT → REASONING (default intent, not explore)
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      assert.strictEqual(stateMachine.state, AgentState.REASONING);

      // REASONING → ACTION (tool calls received)
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);

      // ACTION → CONSTRAINTS (tool calls received again, validate constraints)
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.CONSTRAINTS);

      // CONSTRAINTS → SEQUENCE (plan validated)
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(stateMachine.state, AgentState.SEQUENCE);

      // SEQUENCE → EXECUTE
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(stateMachine.state, AgentState.EXECUTE);

      // EXECUTE → BELIEF_REVISION (observations analyzed)
      stateMachine.dispatch(AgentEvent.OBSERVATION_ANALYZED);
      assert.strictEqual(stateMachine.state, AgentState.BELIEF_REVISION);

      // BELIEF_REVISION → COMPLETE (final answer)
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER: Task complete.' });
      assert.strictEqual(stateMachine.state, AgentState.COMPLETE);
    });

    test('should transition INTENT → EXPLORING for explore intent', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'explore' });
      assert.strictEqual(stateMachine.state, AgentState.EXPLORING);
    });

    test('should stay in REASONING on text-only (not complete immediately)', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TEXT_ONLY);
      assert.strictEqual(stateMachine.state, AgentState.REASONING);
    });
  });

  suite('State Transitions - Error Handling', () => {
    test('should handle build failure and return to PLAN', () => {
      // Setup: reach VERIFY state via active + legacy hybrid flow
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);

      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.CONSTRAINTS);

      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(stateMachine.state, AgentState.SEQUENCE);

      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(stateMachine.state, AgentState.EXECUTE);

      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(stateMachine.state, AgentState.VERIFY);

      // Build fails → PLAN
      stateMachine.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(stateMachine.state, AgentState.PLAN);
      assert.strictEqual(stateMachine.context.buildFailures, 1);
      assert.strictEqual(stateMachine.context.inBuildFixCycle, true);
    });

    test('should handle edit failure and return to PLAN', () => {
      // Setup: reach VERIFY state
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });

      // Edit fails → PLAN
      stateMachine.dispatch(AgentEvent.EDIT_FAILURE);
      assert.strictEqual(stateMachine.state, AgentState.PLAN);
      assert.strictEqual(stateMachine.context.failedEditAttempts, 1);
    });

    test('should fail on loop detection from PLAN state', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.CONSTRAINTS);

      // Loop detected from PLAN (not from ACTION/CONSTRAINTS)
      // Need to get to PLAN state first
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      sm.dispatch(AgentEvent.SEQUENCE_READY);
      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.state, AgentState.PLAN);

      sm.dispatch(AgentEvent.LOOP_DETECTED);
      assert.strictEqual(sm.state, AgentState.FAILED);
    });

    test('should fail on max iterations from PLAN state', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      sm.dispatch(AgentEvent.SEQUENCE_READY);
      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.state, AgentState.PLAN);

      sm.dispatch(AgentEvent.MAX_ITERATIONS);
      assert.strictEqual(sm.state, AgentState.FAILED);
    });

    test('should fail on max failures', () => {
      // Setup: reach PLAN state with build failures
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      sm.dispatch(AgentEvent.SEQUENCE_READY);
      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });

      // 3 build failures
      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.state, AgentState.PLAN);
      assert.strictEqual(sm.context.buildFailures, 1);

      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.context.buildFailures, 2);

      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.context.buildFailures, 3);

      // Next failure should trigger MAX_FAILURES → FAILED
      sm.dispatch(AgentEvent.MAX_FAILURES);
      assert.strictEqual(sm.state, AgentState.FAILED);
    });
  });

  suite('Plan-Only Loop Detection', () => {
    test('should track consecutive plan-only responses', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);

      // First plan-only: REASONING → PLANNING
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      assert.strictEqual(stateMachine.state, AgentState.PLANNING);
      assert.strictEqual(stateMachine.context.consecutivePlanning, 1);

      // Second plan-only: PLANNING → PLANNING (guard consecutivePlanning < 1 fails, so no transition)
      // But consecutivePlans tracking happens in ACTION state self-loop, not PLANNING
      // After PLANNING, PLAN_ONLY has no matching transition (guard fails), state stays PLANNING
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      assert.strictEqual(stateMachine.state, AgentState.PLANNING);
    });

    test('should reset consecutive plans on tool calls', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      assert.strictEqual(stateMachine.state, AgentState.PLANNING);

      // Now use tools: PLANNING → ACTION
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);
      assert.strictEqual(stateMachine.context.consecutivePlanning, 0);
    });

    test('should detect stuck plan loop via inPlanLoop flag', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);

      // PLAN_ONLY in ACTION counts as violation, sets inPlanLoop after 2
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      assert.strictEqual(stateMachine.context.inPlanLoop, true);
    });
  });

  suite('Build-Fix Cycle', () => {
    test('should track consecutive successful edits', () => {
      // Reach VERIFY via hybrid flow
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(stateMachine.state, AgentState.VERIFY);

      // Edit success → PLAN
      stateMachine.dispatch(AgentEvent.EDIT_SUCCESS);
      assert.strictEqual(stateMachine.state, AgentState.PLAN);
      assert.strictEqual(stateMachine.context.consecutiveEdits, 1);

      // Another successful edit in PLAN state
      stateMachine.dispatch(AgentEvent.EDIT_SUCCESS);
      assert.strictEqual(stateMachine.context.consecutiveEdits, 2);
    });

    test('should suggest build verification after consecutive edits', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });

      stateMachine.dispatch(AgentEvent.EDIT_SUCCESS);
      stateMachine.dispatch(AgentEvent.EDIT_SUCCESS);

      assert.strictEqual(stateMachine.shouldForceBuild(), true);
    });

    test('should detect stuck build-fix cycle', () => {
      // Simulate 3 build failures from PLAN state without resetting (reset clears inBuildFixCycle)
      for (let i = 0; i < 3; i++) {
        stateMachine.dispatch(AgentEvent.USER_INPUT);
        stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
        stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
        stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
        stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
        stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
        stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
        stateMachine.dispatch(AgentEvent.BUILD_FAILURE);
      }

      assert.strictEqual(stateMachine.isBuildFixCycleStuck(), true);
    });
  });

  suite('Tool Call Loop Detection', () => {
    test('should detect repeated tool calls', () => {
      stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 150);
      stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 145);
      stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 140);

      const isLoop = stateMachine.detectLoop('search_files', { pattern: 'UserService' }, 3);
      assert.strictEqual(isLoop, true);
    });

    test('should not flag different tool calls as loops', () => {
      stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 150);
      stateMachine.recordToolCall('read_file', { path: 'src/UserService.kt' }, 'File content...', undefined, 50);

      const isLoop = stateMachine.detectLoop('read_file', { path: 'src/UserService.kt' }, 2);
      assert.strictEqual(isLoop, false);
    });

    test('should not flag same tool with different args as loops', () => {
      stateMachine.recordToolCall('search_files', { pattern: 'UserService' }, 'Found 5 files', undefined, 150);
      stateMachine.recordToolCall('search_files', { pattern: 'OrderService' }, 'Found 3 files', undefined, 140);

      const isLoop = stateMachine.detectLoop('search_files', { pattern: 'OrderService' }, 2);
      assert.strictEqual(isLoop, false);
    });
  });

  suite('Constraints Validation', () => {
    test('should pass valid tool calls', () => {
      const toolCalls = [
        { toolName: 'read_file', args: { path: 'src/main.kt' } },
        { toolName: 'apply_edits', args: { path: 'src/main.kt', edits: [{ search: 'old', replace: 'new' }] } },
      ];

      const validation = stateMachine.validateConstraints(toolCalls);
      assert.strictEqual(validation.passed, true);
      assert.deepStrictEqual(validation.violations, []);
    });

    test('should detect destructive commands', () => {
      const toolCalls = [
        { toolName: 'run_terminal', args: { command: 'rm -rf /tmp/cache' } },
      ];

      const validation = stateMachine.validateConstraints(toolCalls);
      assert.strictEqual(validation.passed, false);
      assert.ok(validation.violations.some(v => v.includes('Destructive command blocked')));
      assert.strictEqual(validation.safetyFlags.isDestructive, true);
    });

    test('should NOT block network reads whose URL contains ?format=', () => {
      // Regression: `command.includes('format')` used to flag any URL query
      // (e.g. `curl "...?format=3"`) as destructive, starving the agent.
      for (const command of [
        'curl -s "https://wttr.in/Brussels?format=3"',
        'curl https://wttr.in/Brussels?format=3',
        'powershell -Command "(Invoke-RestMethod -Uri \'https://wttr.in/Brussels?format=3\')"',
      ]) {
        const validation = stateMachine.validateConstraints([{ toolName: 'run_terminal', args: { command } }]);
        assert.strictEqual(validation.passed, true, `should allow: ${command}`);
        assert.strictEqual(validation.violations.length, 0, `no violations for: ${command}`);
      }
    });

    test('should still block a real disk-format command', () => {
      const validation = stateMachine.validateConstraints([
        { toolName: 'run_terminal', args: { command: 'format C: /fs:ntfs' } },
      ]);
      assert.strictEqual(validation.passed, false);
      assert.ok(validation.violations.some(v => v.includes('Destructive command blocked')));
    });

    test('should detect excessive edits', () => {
      const toolCalls = [
        { 
          toolName: 'apply_edits', 
          args: { 
            path: 'src/main.kt', 
            edits: Array(60).fill({ search: 'old', replace: 'new' }) 
          } 
        },
      ];

      const validation = stateMachine.validateConstraints(toolCalls);
      assert.strictEqual(validation.passed, false);
      assert.ok(validation.violations.some(v => v.includes('Too many edits')));
    });

    test('should detect search loops', () => {
      // First search
      stateMachine.updateContext({
        lastSearchPattern: 'UserService',
        lastSearchFiles: ['src/UserService.kt'],
      });

      const toolCalls = [
        { toolName: 'search_files', args: { pattern: 'UserService' } },
      ];

      const validation = stateMachine.validateConstraints(toolCalls);
      assert.ok(validation.warnings.some(w => w.includes('already used')));
    });
  });

  suite('Sequence Optimization', () => {
    test('should order tools by priority', () => {
      const toolCalls = [
        { toolName: 'run_build', args: {}, toolCallId: '1' },
        { toolName: 'read_file', args: { path: 'src/main.kt' }, toolCallId: '2' },
        { toolName: 'apply_edits', args: { path: 'src/main.kt', edits: [] }, toolCallId: '3' },
      ];

      const sequence = stateMachine.optimizeSequence(toolCalls);
      
      // Read operations should come first
      assert.strictEqual(sequence[0].toolName, 'read_file');
      // Then edits
      assert.strictEqual(sequence[1].toolName, 'apply_edits');
      // Then build
      assert.strictEqual(sequence[2].toolName, 'run_build');
    });
  });

  suite('Tool Filtering', () => {
    test('should return all tools in normal state', () => {
      const filter = stateMachine.getToolFilter();
      assert.strictEqual(filter, 'all');
    });

    test('should return read_only in COMPLETE state', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug' });
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(stateMachine.state, AgentState.VERIFY);

      // TEXT_ONLY in VERIFY: first two go to VERIFY (self-loop), third goes to COMPLETE
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done again.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER.' });
      assert.strictEqual(stateMachine.state, AgentState.COMPLETE);

      const filter = stateMachine.getToolFilter();
      assert.strictEqual(filter, 'read_only');
    });

    test('should return all in COMPLETE state for explore/default intent', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(stateMachine.state, AgentState.VERIFY);

      // Reach COMPLETE via TEXT_ONLY limit
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done again.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER.' });
      assert.strictEqual(stateMachine.state, AgentState.COMPLETE);

      const filter = stateMachine.getToolFilter();
      assert.strictEqual(filter, 'all');
    });

    test('should return read_only in FAILED state', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      sm.dispatch(AgentEvent.SEQUENCE_READY);
      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      sm.dispatch(AgentEvent.BUILD_FAILURE);
      sm.dispatch(AgentEvent.MAX_ITERATIONS);
      assert.strictEqual(sm.state, AgentState.FAILED);

      const filter = sm.getToolFilter();
      assert.strictEqual(filter, 'read_only');
    });

    test('should return fix_only when stuck in plan loop', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(stateMachine.state, AgentState.ACTION);

      // PLAN_ONLY in ACTION counts as violation, sets inPlanLoop after 2
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      stateMachine.dispatch(AgentEvent.PLAN_ONLY);
      assert.strictEqual(stateMachine.context.inPlanLoop, true);
      assert.strictEqual(stateMachine.context.consecutivePlans, 2);

      const filter = stateMachine.getToolFilter();
      assert.strictEqual(filter, 'fix_only');
    });
  });

  suite('State History', () => {
    test('should track state transitions', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);

      const history = stateMachine.getLastTransitions(10);
      assert.strictEqual(history.length, 3);
      assert.strictEqual(history[0].from, AgentState.IDLE);
      assert.strictEqual(history[0].to, AgentState.INTENT);
      assert.strictEqual(history[1].to, AgentState.REASONING);
      assert.strictEqual(history[2].to, AgentState.ACTION);
    });

    test('should provide last event', () => {
      assert.strictEqual(stateMachine.lastEvent, null);

      stateMachine.dispatch(AgentEvent.USER_INPUT);
      assert.strictEqual(stateMachine.lastEvent, AgentEvent.USER_INPUT);

      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      assert.strictEqual(stateMachine.lastEvent, AgentEvent.INTENT_CLASSIFIED);
    });

    test('should count transitions to specific state', () => {
      // Cycle through ACTION state multiple times
      for (let i = 0; i < 3; i++) {
        stateMachine.dispatch(AgentEvent.USER_INPUT);
        stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
        stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
        stateMachine.reset();
      }

      // Note: This test shows the concept, but reset clears history
      // In real usage, you'd check history without resetting
    });
  });

  suite('Metrics Tracking', () => {
    test('should track tool call metrics', () => {
      stateMachine.recordToolCall('read_file', { path: 'src/main.kt' }, 'content', undefined, 50);
      stateMachine.recordToolCall('apply_edits', { path: 'src/main.kt', edits: [] }, '✅ Applied', undefined, 100);
      stateMachine.recordToolCall('run_build', {}, '❌ FAILED', 'Build error', 5000);

      const metrics = stateMachine.context.metrics;
      assert.strictEqual(metrics.totalToolCalls, 3);
      assert.strictEqual(metrics.successfulToolCalls, 2);
      assert.strictEqual(metrics.failedToolCalls, 1);
      assert.ok(Math.abs(metrics.averageToolDurationMs - 1716.67) < 1);
    });

    test('should increment iteration counter', () => {
      assert.strictEqual(stateMachine.context.iteration, 0);
      
      stateMachine.incrementIteration();
      assert.strictEqual(stateMachine.context.iteration, 1);
      
      stateMachine.incrementIteration();
      assert.strictEqual(stateMachine.context.iteration, 2);
    });
  });

  suite('State Checks', () => {
    test('should check current state', () => {
      assert.strictEqual(stateMachine.is(AgentState.IDLE), true);
      assert.strictEqual(stateMachine.is(AgentState.PLAN), false);

      stateMachine.dispatch(AgentEvent.USER_INPUT);
      assert.strictEqual(stateMachine.is(AgentState.IDLE), false);
      assert.strictEqual(stateMachine.is(AgentState.INTENT), true);
    });

    test('should check if in any of multiple states', () => {
      assert.strictEqual(stateMachine.isAny(AgentState.IDLE, AgentState.PLAN), true);
      assert.strictEqual(stateMachine.isAny(AgentState.COMPLETE, AgentState.FAILED), false);
    });

    test('should check if terminal state', () => {
      assert.strictEqual(stateMachine.isTerminal(), false);

      stateMachine.dispatch(AgentEvent.USER_INPUT);
      stateMachine.dispatch(AgentEvent.INTENT_CLASSIFIED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      stateMachine.dispatch(AgentEvent.PLAN_VALIDATED);
      stateMachine.dispatch(AgentEvent.SEQUENCE_READY);
      stateMachine.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done again.' });
      stateMachine.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER.' });
      
      assert.strictEqual(stateMachine.isTerminal(), true);
    });
  });

  suite('Context Updates', () => {
    test('should update context directly', () => {
      stateMachine.updateContext({
        intentType: 'debug',
        taskDescription: 'Fix compilation error',
      });

      assert.strictEqual(stateMachine.context.intentType, 'debug');
      assert.strictEqual(stateMachine.context.taskDescription, 'Fix compilation error');
    });

    test('should preserve existing context on update', () => {
      stateMachine.dispatch(AgentEvent.USER_INPUT);
      
      stateMachine.updateContext({
        intentType: 'debug',
      });

      assert.strictEqual(stateMachine.context.iteration, 1); // Preserved
      assert.strictEqual(stateMachine.context.intentType, 'debug'); // Updated
    });
  });

  suite('Phase 1: Table-Driven Transition Coverage', () => {
    const BRIDGE_EVENTS: AgentEvent[] = [
      AgentEvent.USER_INPUT,
      AgentEvent.INTENT_CLASSIFIED,
      AgentEvent.TOOL_CALLS_RECEIVED,
      AgentEvent.TEXT_ONLY,
      AgentEvent.REASONING,
      AgentEvent.PLAN_ONLY,
      AgentEvent.PLAN_VALIDATED,
      AgentEvent.PLAN_INVALID,
      AgentEvent.SEQUENCE_READY,
      AgentEvent.TOOLS_EXECUTED,
      AgentEvent.OBSERVATION_ANALYZED,
      AgentEvent.CONTRADICTIONS_DETECTED,
      AgentEvent.TOOL_FAILED,
      AgentEvent.BUILD_SUCCESS,
      AgentEvent.BUILD_FAILURE,
      AgentEvent.EDIT_SUCCESS,
      AgentEvent.EDIT_FAILURE,
      AgentEvent.WRITE_SUCCESS,
      AgentEvent.LOOP_DETECTED,
      AgentEvent.MAX_ITERATIONS,
      AgentEvent.CANCELLED,
      AgentEvent.TIMEOUT,
      AgentEvent.MAX_FAILURES,
      AgentEvent.RETRY,
      AgentEvent.USER_CONFIRMED,
      AgentEvent.USER_REJECTED,
      AgentEvent.SERVER_STARTED,
      AgentEvent.SERVER_FAILURE,
      AgentEvent.WRITE_FAILURE,
    ];

    test('every non-terminal state has at least one outgoing transition', () => {
      const result = validateTransitions(true);
      assert.strictEqual(result.warnings.length, 0,
        `All non-terminal states should have outgoing transitions, got warnings: ${result.warnings.join(', ')}`);
    });

    test('every bridge event is valid enum value', () => {
      for (const event of BRIDGE_EVENTS) {
        assert.ok(Object.values(AgentEvent).includes(event),
          `${event} should be a valid AgentEvent`);
      }
    });

    test('strict transition validation passes (no missing edges for non-terminal states)', () => {
      assert.doesNotThrow(() => {
        validateTransitions(true);
      }, 'Strict transition validation should pass - no missing edges');
    });
  });

  suite('Phase 1: Scenario Tests', () => {
    test('multi-tool read batch then final answer', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'default' });
      assert.strictEqual(sm.state, AgentState.REASONING);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.OBSERVATION_ANALYZED);
      assert.strictEqual(sm.state, AgentState.BELIEF_REVISION);

      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER: Task complete.' });
      assert.strictEqual(sm.state, AgentState.COMPLETE);
    });

    test('batch then more tools (COMPLETE → ACTION resumes)', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'default' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(sm.state, AgentState.VERIFY);

      // Reach COMPLETE via TEXT_ONLY limit (MAX_VERIFY_TEXT_ONLY = 2)
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done.' });
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done again.' });
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER.' });
      assert.strictEqual(sm.state, AgentState.COMPLETE);

      // Tool calls received while in COMPLETE → ACTION (unguarded edge from Phase 0)
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);
    });

    test('edit then build success path', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'create' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(sm.state, AgentState.VERIFY);

      sm.dispatch(AgentEvent.EDIT_SUCCESS);
      assert.strictEqual(sm.state, AgentState.PLAN);

      // From PLAN, go back to ACTION via tool calls, then through flow to COMPLETE
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(sm.state, AgentState.VERIFY);

      // Build success → COMPLETE
      sm.dispatch(AgentEvent.BUILD_SUCCESS);
      assert.strictEqual(sm.state, AgentState.COMPLETE);
    });

    test('edit then build failure → replan', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'create' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(sm.state, AgentState.VERIFY);

      sm.dispatch(AgentEvent.EDIT_SUCCESS);
      assert.strictEqual(sm.state, AgentState.PLAN);

      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.state, AgentState.PLAN);
      assert.strictEqual(sm.context.buildFailures, 1);
    });

    test('destructive command leads to PAUSED', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.updateContext({
        constraintsValidation: {
          passed: true,
          violations: [],
          warnings: [],
          safetyFlags: { requiresConfirmation: true, isDestructive: true, modifiesFiles: true, runsExternalProcess: true },
        },
      });
      sm.dispatch(AgentEvent.PLAN_INVALID);
      assert.strictEqual(sm.state, AgentState.PAUSED);

      sm.dispatch(AgentEvent.USER_CONFIRMED);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      const sm2 = new AgentStateMachine();
      sm2.dispatch(AgentEvent.USER_INPUT);
      sm2.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'debug' });
      sm2.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm2.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm2.updateContext({
        constraintsValidation: {
          passed: true,
          violations: [],
          warnings: [],
          safetyFlags: { requiresConfirmation: true, isDestructive: true, modifiesFiles: true, runsExternalProcess: true },
        },
      });
      sm2.dispatch(AgentEvent.PLAN_INVALID);
      assert.strictEqual(sm2.state, AgentState.PAUSED);
      sm2.dispatch(AgentEvent.USER_REJECTED);
      assert.strictEqual(sm2.state, AgentState.PLAN);
    });

    test('loop detection from PLAN state', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.ACTION);

      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      assert.strictEqual(sm.state, AgentState.CONSTRAINTS);

      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      assert.strictEqual(sm.state, AgentState.SEQUENCE);

      sm.dispatch(AgentEvent.SEQUENCE_READY);
      assert.strictEqual(sm.state, AgentState.EXECUTE);

      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      assert.strictEqual(sm.state, AgentState.VERIFY);

      sm.dispatch(AgentEvent.BUILD_FAILURE);
      assert.strictEqual(sm.state, AgentState.PLAN);

      sm.dispatch(AgentEvent.LOOP_DETECTED);
      assert.strictEqual(sm.state, AgentState.FAILED);
    });

    test('CANCELLED from every state that has CANCELLED transition goes to FAILED', () => {
      const statesWithCancel = [
        AgentState.INTENT,
        AgentState.REASONING,
        AgentState.PLANNING,
        AgentState.ACTION,
        AgentState.CONSTRAINTS,
        AgentState.SEQUENCE,
        AgentState.EXECUTE,
        AgentState.VERIFY,
        AgentState.BELIEF_REVISION,
        AgentState.PAUSED,
        AgentState.PLAN,
      ];
      for (const state of statesWithCancel) {
        const sm = new AgentStateMachine();
        (sm as any)._state = state;
        sm.dispatch(AgentEvent.CANCELLED);
        assert.strictEqual(sm.state, AgentState.FAILED,
          `CANCELLED from ${state} should go to FAILED`);
      }
    });

    test('resume then new task with clean counters', () => {
      const sm = new AgentStateMachine();
      sm.dispatch(AgentEvent.USER_INPUT);
      sm.dispatch(AgentEvent.INTENT_CLASSIFIED, { intentType: 'default' });
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.TOOL_CALLS_RECEIVED);
      sm.dispatch(AgentEvent.PLAN_VALIDATED);
      sm.dispatch(AgentEvent.SEQUENCE_READY);
      sm.dispatch(AgentEvent.TOOLS_EXECUTED, { lastBatchHadMutation: true });
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done.' });
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'Done again.' });
      sm.dispatch(AgentEvent.TEXT_ONLY, { lastResponseText: 'FINAL ANSWER.' });
      assert.strictEqual(sm.state, AgentState.COMPLETE);

      // Reset for new task (COMPLETE is terminal; new task starts fresh)
      sm.reset();
      assert.strictEqual(sm.state, AgentState.IDLE);
      assert.strictEqual(sm.context.consecutiveTextOnly, 0);
      assert.strictEqual(sm.context.consecutivePlanning, 0);
      assert.strictEqual(sm.context.consecutiveReasoning, 0);

      // New task begins
      sm.dispatch(AgentEvent.USER_INPUT);
      assert.strictEqual(sm.state, AgentState.INTENT);
    });
  });
});
