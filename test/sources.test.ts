import { describe, expect, it } from 'vitest';
import { describeSource } from '../web/src/sources.js';

describe('short source labels (interface language) with the full chain kept', () => {
  it('calculations: short label + localized date; formula and root data kept for the click-through', () => {
    const src = 'Kasica calc: commission + FX conversion; data: XTB International, Account information (xtb.com/int): Currency conversion fee 0.5% | NBS zvanični srednji kurs 26.11.2026';
    const sr = describeSource(src, '2026-11-27', 'sr');
    expect(sr).toMatchObject({ short: 'Kasica obračun · XTB, xtb.com, NBS srednji kurs', date: '27.11.2026.', formula: 'commission + FX conversion' });
    expect(sr.roots).toHaveLength(2);
    expect(describeSource(src, '2026-11-27', 'en').short).toBe('Kasica calculation · XTB, xtb.com, NBS middle rate');
  });

  it('plain sources: no mixing of languages in the short label', () => {
    const raif = 'Raiffeisen banka, Tarifa naknada i troškova za fizička lica – Standard, primena od 14.07.2026, Inostrane hartije 2.2';
    expect(describeSource(raif, '2026-07-14', 'en').short).toBe('Raiffeisen tariff');
    expect(describeSource(raif, '2026-07-14', 'sr').short).toBe('Raiffeisen tarifa');
    expect(describeSource('Synthetic demo price (fictional client)', '2026-11-01', 'sr')).toMatchObject({ short: 'Sintetička cena', date: '01.11.2026.' });
    expect(describeSource('Not published in the source (Ilirika)', '2024-03-04', 'sr').short).toBe('Nije objavljeno u izvoru');
  });
});
