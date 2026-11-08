/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

import type {SettingDescriptor} from './SettingDescriptor';
import type {ProviderRules} from './ProviderRules';

export interface SettingsSection {
  id: string;
  title: string;
  order: number;
  settings: SettingDescriptor[];
  /** Optional nested sections for tree view */
  children?: SettingsSection[];
}

export interface SettingsSchema {
  sections: SettingsSection[];
  /** Provider‑specific rule collections */
  providerRules?: ProviderRules;
}
