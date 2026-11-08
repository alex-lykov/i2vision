/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// SettingsRegistry - aggregates provider descriptors and UI sections

import {SettingDescriptor} from '../model/SettingDescriptor';
import {BUILTIN_SETTING_DESCRIPTORS} from './builtinSettings';

import {SettingsSchema, SettingsSection} from '../model/SettingsSchema';

export class SettingsRegistry {
  private descriptors: SettingDescriptor[] = [];

  constructor() {
    // Load built-in setting descriptors
    this.descriptors.push(...BUILTIN_SETTING_DESCRIPTORS);
    // TODO: load custom descriptors from workspace config
  }

  /**
   * Build a hierarchical schema where sections can contain nested sub-sections.
   * The hierarchy is derived from the section string using '/' as a delimiter.
   */
  getHierarchicalSchema(): SettingsSchema {
    // Root for provider sections
    const providersRootId = 'providers';
    const providersRoot: SettingsSection = {
      id: providersRootId,
      title: 'Providers',
      order: 0,
      settings: [],
      children: []
    };

    // Map for non‑provider sections (original flat sections)
    const providerMap: Map<string, SettingsSection> = new Map();
    const otherSectionsMap: Map<string, SettingsSection> = new Map();

    // Helper to create/reuse a section in a map using a normalised key
    const getOrCreate = (map: Map<string, SettingsSection>, pathParts: string[], fullPath: string): SettingsSection => {
      const normalizedPath = fullPath.toLowerCase();
      const id = normalizedPath.replace(/\s+/g, '-');
      // Reuse Providers root if we are at that level
      if (normalizedPath === providersRootId) {
        return providersRoot;
      }
      let section = map.get(normalizedPath);
      if (!section) {
        section = {
          id,
          title: pathParts[pathParts.length - 1] || fullPath,
          order: 0,
          settings: [],
          children: []
        };
        map.set(normalizedPath, section);
        // Link to parent if parent exists (only for provider map)
        if (pathParts.length > 1) {
          const parentPath = pathParts.slice(0, -1).join('/');
          const normalizedParentPath = parentPath.toLowerCase().replace(/\s+/g, '-');
          const parent = map.get(normalizedParentPath);
          if (parent && !parent.children!.some(c => c.id === (section!).id)) {
            parent.children!.push(section);
          }
        } else {
          // Top‑level sections (non‑provider) are linked directly under the Providers root
          if ((section!).id !== providersRootId && !providersRoot.children!.some(c => c.id === (section!).id)) {
            providersRoot.children!.push(section);
          }
        }
      }
      return section;
    };

    for (const desc of this.descriptors) {
      if (desc.provider) {
        // Provider based hierarchy – placed under the Providers root
        const provider = desc.provider;
        const baseSection = desc.category ? `${provider}/${desc.category}` : provider;
        const parts = baseSection.split('/').map(p => p.trim()).filter(Boolean);
        // Ensure the hierarchy is under the Providers root
        const fullParts = ['Providers', ...parts];
        let parent: SettingsSection | undefined;
        for (let i = 0; i < fullParts.length; i++) {
          const fullPath = fullParts.slice(0, i + 1).join('/');
          const section = getOrCreate(providerMap, fullParts.slice(0, i + 1), fullPath);
          if (parent) {
            if (!parent.children!.some(c => c.id === section.id)) {
              parent.children!.push(section);
            }
          }
          parent = section;
        }
        if (parent) {
          parent.settings.push(desc);
        }
      } else {
        // Non‑provider sections – keep the original flat behaviour
        const baseSection = desc.section || 'General';
        const id = baseSection.toLowerCase().replace(/\s+/g, '-');
        let section = otherSectionsMap.get(id);
        if (!section) {
          section = {
            id,
            title: baseSection,
            order: 0,
            settings: [],
            children: []
          };
          otherSectionsMap.set(id, section);
        }
        section.settings.push(desc);
      }
    }

    // Combine Providers root with any other top‑level sections
    const otherSections = Array.from(otherSectionsMap.values());
    const topLevel = [providersRoot, ...otherSections];
    return { sections: topLevel };
  }

  /** Register additional descriptors */
  registerMany(descriptors: SettingDescriptor[]): void {
    this.descriptors.push(...descriptors);
  }

  /** Get all descriptors */
  getDescriptors(): SettingDescriptor[] {
    return this.descriptors;
  }

  // Deprecated: flat schema generation removed – use hierarchical schema instead
  // getSchema(): SettingsSchema { /* deprecated */ }
}
