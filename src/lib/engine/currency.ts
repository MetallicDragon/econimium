/**
 * Currencies, and converting between them.
 *
 * Eco servers usually have several currencies circulating at once, and a store
 * can only price in one of them — so the same shelf has to be quoted twice,
 * once per shop. Everything the engine computes is denominated in a single
 * base currency, and conversion happens at the moment of display.
 *
 * That is exact, not an approximation. Every currency-denominated input enters
 * the solve linearly — costs are sums of quantity × price, and markup and tax
 * are dimensionless multipliers — so scaling the base scales every derived
 * figure by the same factor. Converting a finished number gives precisely the
 * answer you would get by re-pricing the whole economy in that currency.
 */

import type { Currency } from './types.ts';

/**
 * The currency every stored figure is denominated in.
 *
 * Its id is fixed so a saved patch can always name it and so a dataset always
 * has something to fall back on; only its display name is the user's to
 * change, since what the base *is* varies by server.
 */
export const BASE_CURRENCY_ID = 'base';

export function baseCurrency(): Currency {
  return { id: BASE_CURRENCY_ID, name: 'Base currency', symbol: '', ratePerBase: 1 };
}

/** What a dataset starts with: one currency, which is by definition the base. */
export function defaultCurrencies(): Currency[] {
  return [baseCurrency()];
}

/**
 * The named currency, falling back to the base.
 *
 * An id that no longer resolves — a currency deleted while a shelf still
 * pointed at it — must show base-currency numbers rather than blank the row.
 */
export function findCurrency(currencies: Currency[], id: string | null | undefined): Currency {
  return (
    currencies.find((currency) => currency.id === id) ??
    currencies.find((currency) => currency.id === BASE_CURRENCY_ID) ??
    baseCurrency()
  );
}

/** True once there is something to switch between. */
export function hasAlternates(currencies: Currency[]): boolean {
  return currencies.length > 1;
}

/** A base-currency figure, expressed in `currency`. */
export function convert(value: number | null | undefined, currency: Currency): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (!isUsableRate(currency.ratePerBase)) return null;
  return value * currency.ratePerBase;
}

/**
 * A figure typed in `currency`, back in base terms.
 *
 * Used for the fields the user edits while looking at a converted view: they
 * enter what they mean to charge at that store, and it is stored in base like
 * everything else.
 */
export function toBase(value: number | null | undefined, currency: Currency): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  if (!isUsableRate(currency.ratePerBase)) return null;
  return value / currency.ratePerBase;
}

/**
 * A rate of zero or less can't be converted through in either direction, and
 * happens routinely while a rate is being typed. Such figures read as unpriced
 * rather than as 0 or ∞.
 */
function isUsableRate(rate: number): boolean {
  return Number.isFinite(rate) && rate > 0;
}
