/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import type {SettingDescriptor} from './SettingDescriptor';
import type {ProviderRules} from './ProviderRules';

/**
 * One node of the settings navigation tree.
 *
 * The tree is exactly two levels deep: a **category** node (a node whose
 * `group` is `null`) and its **sections** (nodes whose `group` is the id of
 * their category). A section node carries the settings shown in the options
 * pane; a category node only navigates.
 */
export interface SettingsSection {
  id: string;
  title: string;
  order: number;
  settings: SettingDescriptor[];
  /** Child nodes (sections of a category). Decorated sections may nest. */
  children?: SettingsSection[];
  /**
   * Owning category id. `null` marks a category node; `undefined` is treated
   * as "own category" for descriptors that only carry a `section` name.
   */
  group?: string | null;
}

export interface SettingsSchema {
  sections: SettingsSection[];
  /** Provider‑specific rule collections */
  providerRules?: ProviderRules;
}
