/**
 * Works out everything that feeds one item's price.
 *
 * The costing engine can say *that* an item is unpriceable, but not what you'd
 * have to fill in to fix it. This walks an item's dependency chain and collects
 * the settings that reach it — the prices, recipe choices, skills and tables —
 * separating the ones actually blocking the calculation from the ones that are
 * merely relevant.
 *
 * The walk stops wherever the cost stops depending on what's below: at an item
 * priced by hand, at an item you lack the skill or talent to make, and at a product whose
 * recipe you haven't picked yet. In the first two cases the price is simply
 * what you'd pay. In the third, which alternatives a *different* recipe would
 * have needed is a question you can't answer until you've chosen — so asking it
 * early would bury one real decision under a tree of hypothetical ones.
 */

import { hasLearned, hasSkillFor, isRecipeAvailable } from './economy.ts';
import type { Solution } from './prices.ts';
import type { GameData, Recipe } from './types.ts';

export interface RecipeChoice {
  product: string;
  recipes: Array<{ name: string; table: string; skill: string; active: boolean }>;
  /** False when nothing is enabled, so the product can't be made at all. */
  decided: boolean;
}

export interface TagGap {
  tag: string;
  members: string[];
}

/** An item in the chain whose price has to come from you. */
export interface PriceGap {
  item: string;
  /**
   * `no-recipe` — nothing in the game makes it, so it's a raw material.
   * `unknown-skill` — it is craftable, but not by you, so you'd buy it.
   * `unknown-talent` — you have the skill, but not the talent that unlocks it.
   * `set` — you've already given it a price, which is what stops the walk.
   */
  reason: 'no-recipe' | 'unknown-skill' | 'unknown-talent' | 'set';
  /** Skills you lack that would let you make it instead. */
  skills: string[];
  /** Ids of talents you lack, on recipes you already have the skill for. */
  talents: string[];
}

export interface ItemRequirements {
  item: string;
  /** Whether the item currently has a cost. */
  priced: boolean;

  // --- Things that block the calculation -----------------------------------
  /** Items in the chain you can't make, and haven't priced. */
  unpricedItems: PriceGap[];
  /**
   * Every leaf of the chain whose price is yours to set — the ones above plus
   * the ones you've already answered. Kept together so a price stays editable
   * after you enter it, rather than the field vanishing on the first keystroke.
   */
  priceInputs: PriceGap[];
  /** Tag ingredients where nothing carrying the tag is priced. */
  unpricedTags: TagGap[];
  /** Every recipe still to be chosen, this item's own included. */
  undecided: RecipeChoice[];

  // --- Things that are relevant but not blocking ---------------------------
  /**
   * How this item itself is made, when that's a decision — kept apart from the
   * rest because it's the one you came here to make, and everything below it
   * only appears once it's settled.
   */
  ownChoice: RecipeChoice | null;
  /** Recipe choices on ingredients further down the chain. */
  choices: RecipeChoice[];
  skills: string[];
  /** Ids of the unlocking talents the chain relies on. */
  talents: string[];
  tables: string[];
}

export function collectRequirements(
  data: GameData,
  solution: Solution,
  item: string,
): ItemRequirements {
  const itemsByName = new Map(data.items.map((i) => [i.name, i]));
  const { economy } = solution;

  /** Recipes you've learned enough to use, and every recipe, kept apart. */
  const producersOf = new Map<string, Recipe[]>();
  const anyProducerOf = new Map<string, Recipe[]>();
  for (const recipe of data.recipes) {
    const primary = recipe.products[0];
    if (!primary) continue;

    push(anyProducerOf, primary.item, recipe);
    // `active` is deliberately not checked here — which recipe is enabled is a
    // choice the panel offers, so an unchosen product must still be reachable.
    if (hasLearned(recipe, economy)) {
      push(producersOf, primary.item, recipe);
    }
  }

  const unpricedItems = new Map<string, PriceGap>();
  /** Leaves already answered with a hand-set price. */
  const pricedInputs = new Map<string, PriceGap>();
  const unpricedTags = new Map<string, TagGap>();
  const choices = new Map<string, RecipeChoice>();
  const skills = new Set<string>();
  const talents = new Set<string>();
  const tables = new Set<string>();
  const visited = new Set<string>();

  function visit(name: string): void {
    if (visited.has(name)) return;
    visited.add(name);

    const definition = itemsByName.get(name);
    // A hand-set price ends the chain: nothing below it affects the cost. It's
    // still worth reporting, since it's a number you chose and may want back.
    if (definition?.hasOverride && definition.overrideValue !== null) {
      if (name !== item) pricedInputs.set(name, { item: name, reason: 'set', skills: [], talents: [] });
      return;
    }

    const producers = producersOf.get(name) ?? [];
    if (producers.length === 0) {
      if (solution.prices.get(name)?.cost !== null) return;
      // Either nothing makes it, or nothing *you* can make does. Both leave the
      // price to you; the difference is only in how it's explained.
      const blocked = anyProducerOf.get(name) ?? [];
      // A missing skill is reported before the talent behind it: you can't take
      // a talent in a skill you don't have.
      const unskilled = blocked.filter((recipe) => !hasSkillFor(recipe, economy));
      const untalented = blocked.filter((recipe) => hasSkillFor(recipe, economy));
      unpricedItems.set(name, {
        item: name,
        reason:
          untalented.length > 0
            ? 'unknown-talent'
            : unskilled.length > 0
              ? 'unknown-skill'
              : 'no-recipe',
        skills: [...new Set(unskilled.map((recipe) => recipe.skill))].sort(),
        talents: [...new Set(untalented.map((recipe) => recipe.requiredTalent!))].sort(),
      });
      return;
    }

    const enabled = producers.filter((recipe) => isRecipeAvailable(recipe, economy));

    // Worth showing when there's genuinely something to pick: several ways to
    // make it, or nothing picked at all. A lone enabled recipe is no decision.
    if (producers.length > 1 || enabled.length === 0) {
      choices.set(name, {
        product: name,
        recipes: producers.map((recipe) => ({
          name: recipe.name,
          table: recipe.table,
          skill: recipe.skill,
          active: recipe.active,
        })),
        decided: enabled.length > 0,
      });
    }

    // Descend only through recipes you've actually chosen. An unsettled product
    // ends the walk here: what its alternatives would each need is a question
    // that only has an answer once one of them is picked.
    for (const recipe of enabled) {
      if (recipe.skill) skills.add(recipe.skill);
      if (recipe.requiredTalent) talents.add(recipe.requiredTalent);
      if (recipe.table) tables.add(recipe.table);

      for (const input of recipe.inputs) {
        if (!input.isTag) {
          visit(input.item);
          continue;
        }
        const resolved = solution.tagPrices.get(input.item);
        if (resolved) {
          visit(resolved.item);
        } else if (!unpricedTags.has(input.item)) {
          // Deliberately not recursing into every member — pricing any one of
          // them resolves the tag, so listing them is the actionable thing.
          unpricedTags.set(input.item, {
            tag: input.item,
            members: data.tags[input.item] ?? [],
          });
        }
      }
    }
  }

  visit(item);

  const byName = (a: PriceGap, b: PriceGap) => a.item.localeCompare(b.item);
  const gaps = [...unpricedItems.values()].sort(byName);
  const ownChoice = choices.get(item) ?? null;
  const ingredientChoices = [...choices.values()]
    .filter((choice) => choice.product !== item)
    .sort((a, b) => a.product.localeCompare(b.product));

  return {
    item,
    priced: solution.prices.get(item)?.cost !== null,
    unpricedItems: gaps,
    priceInputs: [...gaps, ...pricedInputs.values()].sort(byName),
    unpricedTags: [...unpricedTags.values()].sort((a, b) => a.tag.localeCompare(b.tag)),
    undecided: [ownChoice, ...ingredientChoices].filter(
      (choice): choice is RecipeChoice => choice !== null && !choice.decided,
    ),
    ownChoice,
    choices: ingredientChoices,
    skills: [...skills].sort(),
    talents: [...talents].sort(),
    tables: [...tables].sort(),
  };
}

function push<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
