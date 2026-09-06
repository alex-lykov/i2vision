/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import { getActiveModel, isThinkingEnabled } from '../configuration/modelConfig';
import { ProviderFactory } from './ProviderFactory';

export class LocalAgentProvider {
  private factory: ProviderFactory;

  constructor() {
    this.factory = new ProviderFactory();
  }

  createAgent(): void {
    const model = getActiveModel();
    if (!model) throw new Error('No model configured');
    const thinkingEnabled = isThinkingEnabled() && model.thinkingSupported;
    // Agent creation logic would go here
    console.log(`Creating agent with model ${model.id}, thinkingEnabled=${thinkingEnabled}`);
  }
}
