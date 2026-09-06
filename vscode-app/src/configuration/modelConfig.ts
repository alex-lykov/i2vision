/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import * as vscode from 'vscode';

export interface ModelConfig {
  id: string;
  label: string;
  provider: string;
  thinkingSupported: boolean;
  thinkingMode: 'none' | 'model' | 'tool';
  contextWindow: number;
  maxOutputTokens: number;
  streaming: boolean;
  options: Record<string, any>;
}

export function getModels(): ModelConfig[] {
  const config = vscode.workspace.getConfiguration('vscodeAgent');
  return config.get<ModelConfig[]>('models', []);
}

export function getActiveModel(): ModelConfig | undefined {
  const models = getModels();
  return models.length > 0 ? models[0] : undefined;
}

export function isThinkingEnabled(): boolean {
  return vscode.workspace.getConfiguration('vscodeAgent').get<boolean>('thinkingEnabled', false);
}