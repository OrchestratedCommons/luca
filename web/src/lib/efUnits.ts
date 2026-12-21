// SPDX-License-Identifier: Apache-2.0
//
// Symbols of the emissions factor table that are the same in every language (chemical formulas and the unit),
// so they are not catalog copy.

export const EF_GAS_SYMBOLS = { co2: 'CO2', ch4: 'CH4', n2o: 'N2O' } as const;

/** The unit of an emission factor: tonnes of CO2 equivalent per tonne of production. */
export const EF_UNIT = 't CO2e / t';
