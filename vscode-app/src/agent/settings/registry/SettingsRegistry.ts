/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

// SettingsRegistry - aggregates provider descriptors and UI sections

import {SettingDescriptor} from '../model/SettingDescriptor';
import {BUILTIN_SETTING_DESCRIPTORS} from './builtinSettings';
import {PROVIDER_PROFILES} from '../../../providers/ProviderProfile';

import {SettingsSchema, SettingsSection} from '../model/SettingsSchema';

/** Category `Providers` — its sections are the providers themselves. */
export const PROVIDERS_CATEGORY_ID = 'providers';

/**
 * Category-level metadata for the navigation tree, in display order. A section
 * whose category is not listed here is appended under `More`.
 */
export const SETTINGS_CATEGORIES: ReadonlyArray<{ id: string; title: string }> = [
  { id: PROVIDERS_CATEGORY_ID, title: 'Providers' },
  { id: 'streaming', title: 'Streaming' },
  { id: 'terminal', title: 'Terminal' },
  { id: 'build', title: 'Build' },
  { id: 'ui', title: 'UI' },
  { id: 'userYield', title: 'User Yield' },
  { id: 'agent', title: 'Agent' },
  { id: 'model', title: 'Model' },
  { id: 'proxy', title: 'Proxy' },
  { id: 'advanced', title: 'Advanced' },
  { id: 'prompt', title: 'Prompt' },
  { id: 'more', title: 'More' },
];

export function normalizeSectionId(path: string): string {
  return path.trim().toLowerCase().replace(/\s+/g, '-');
}

/** Section node id of a normal `Category/Section` pair. */
export function settingsSectionId(category: string, section: string): string {
  return `${normalizeSectionId(category)}/${normalizeSectionId(section)}`;
}

/** Section node id of one provider (or one of its categories). */
export function providerSectionId(provider: string, category?: string): string {
  const base = `${PROVIDERS_CATEGORY_ID}/${provider}`;
  return category ? `${base}/${normalizeSectionId(category)}` : base;
}

/**
 * Split a descriptor `section` into its category and section title. Accepts
 * both `Category/Section` paths and plain names (category = section).
 */
export function parseSectionPath(section: string): { category: string; title: string } {
  const [category, title] = section.split('/').map((part) => part.trim());
  return { category: category || 'General', title: title || category || 'General' };
}

export class SettingsRegistry {
  private descriptors: SettingDescriptor[] = [];

  constructor() {
    // Load built-in setting descriptors
    this.descriptors.push(...BUILTIN_SETTING_DESCRIPTORS);
    // TODO: load custom descriptors from workspace config
  }

  /**
   * Build the two-level navigation schema.
   *
   * - Category nodes (`group: null`) follow `SETTINGS_CATEGORIES` order.
   * - Every non-provider descriptor is grouped by its `group` override or the
   *   category part of its `section` path.
   * - Every provider is a section of the `Providers` category, with its
   *   provider-scoped descriptors (`category` = URL / Authentication / Model /
   *   Rate Limiting / …) as children. Provider nodes always exist, even when a
   *   provider has no descriptor yet.
   */
  getHierarchicalSchema(): SettingsSchema {
    const categories = new Map<string, SettingsSection>();
    const categoryOrder = SETTINGS_CATEGORIES.map((c) => c.id);
    const categoryMeta = new Map(SETTINGS_CATEGORIES.map((c) => [c.id, c.title]));

    const getCategory = (id: string): SettingsSection => {
      let category = categories.get(id);
      if (!category) {
        if (!categoryMeta.has(id)) {
          categoryOrder.push(id);
          categoryMeta.set(id, id.charAt(0).toUpperCase() + id.slice(1));
        }
        category = {
          id,
          title: categoryMeta.get(id)!,
          order: categoryOrder.indexOf(id),
          settings: [],
          children: [],
          group: null,
        };
        categories.set(id, category);
      }
      return category;
    };

    const providerSections = new Map<string, SettingsSection>();
    const getProvider = (provider: string): SettingsSection => {
      let node = providerSections.get(provider);
      if (!node) {
        node = {
          id: providerSectionId(provider),
          title: provider,
          order: providerSections.size,
          settings: [],
          children: [],
          group: PROVIDERS_CATEGORY_ID,
        };
        providerSections.set(provider, node);
        getCategory(PROVIDERS_CATEGORY_ID).children!.push(node);
      }
      return node;
    };

    // Providers first, in inventory order.
    for (const provider of Object.keys(PROVIDER_PROFILES)) {
      getProvider(provider);
    }

    const sectionNodes = new Map<string, SettingsSection>();

    /** Descriptors naming a legacy provider id share the profile's node. */
    const profileId = (provider: string): string =>
      (provider in PROVIDER_PROFILES ? provider : Object.keys(PROVIDER_PROFILES).find((id) => id.replace(/-/g, '') === provider.replace(/-/g, '')))
        ?? provider;

    for (const desc of this.descriptors) {
      if (desc.provider) {
        const provider = profileId(desc.provider);
        const node = getProvider(provider);
        // A category-less descriptor lands on the provider node itself.
        let target = node;
        if (desc.category) {
          const id = providerSectionId(provider, desc.category);
          let child = node.children!.find((c) => c.id === id);
          if (!child) {
            child = {
              id,
              title: desc.category,
              order: node.children!.length,
              settings: [],
              children: [],
              group: PROVIDERS_CATEGORY_ID,
            };
            node.children!.push(child);
          }
          target = child;
        }
        target.settings.push(desc);
        continue;
      }

      const parsed = parseSectionPath(desc.section);
      const categoryId = normalizeSectionId(desc.group ?? parsed.category);
      const id = settingsSectionId(categoryId, parsed.title);
      let section = sectionNodes.get(id);
      if (!section) {
        section = {
          id,
          title: parsed.title,
          order: sectionNodes.size,
          settings: [],
          children: [],
          group: categoryId,
        };
        sectionNodes.set(id, section);
        const category = getCategory(categoryId);
        if (!category.children!.some((c) => c.id === id)) {
          category.children!.push(section);
        }
      }
      section.settings.push(desc);
    }

    const ordered = [...categories.values()]
      .sort((a, b) => categoryOrder.indexOf(a.id) - categoryOrder.indexOf(b.id))
      .filter((category) => (category.children ?? []).length > 0);
    return { sections: ordered };
  }

  /** Register additional descriptors */
  registerMany(descriptors: SettingDescriptor[]): void {
    this.descriptors.push(...descriptors);
  }

  /** Get all descriptors */
  getDescriptors(): SettingDescriptor[] {
    return this.descriptors;
  }
}
