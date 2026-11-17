/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// SettingDescriptor - describes a single configurable setting for MVVM UI

export type SettingType = 'boolean' | 'number' | 'string' | 'enum' | 'range';
export type SettingValidator = (value: any) => string[];

export interface SettingDescriptor {
  /** Provider identifier (e.g., 'ollama', 'deepseek') – used for hierarchical grouping */
  provider?: string;
  /** Category within the provider (e.g., 'Model', 'Authentication') */
  category?: string;
  /** Unique key used for storage and retrieval */
  key: string;
  /**
   * UI section name, optionally a `Category/Section` path (e.g.
   * `Agent/Streaming`). The category part decides which navigation category the
   * section belongs to.
   */
  section: string;
  /** Human readable label */
  label: string;
  /** Optional description shown in UI */
  description?: string;
  /** Data type */
  type: SettingType;
  /** Default value */
  defaultValue: any;
  /** Validation constraints */
  validation?: {
    min?: number;
    max?: number;
    enumValues?: string[];
  };
  /** UI hints */
  ui?: {
    order?: number;
    placeholder?: string;
    group?: string;
  };
  /** Additional properties used by view and validation */
  enumValues?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  validator?: SettingValidator;
  /**
   * Category override (e.g., 'Providers', 'Agent'). The section node is placed
   * under this category in the navigation tree when set; otherwise the
   * category is the `Category` part of `section`.
   */
  group?: string;
  order?: number;
  visibility?: 'basic' | 'advanced';
  scope?: 'workspace' | 'user';
}
