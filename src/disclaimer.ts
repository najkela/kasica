export const DISCLAIMER = {
  sr: 'Ovo nije finansijski savet. Kasica samo izveštava na osnovu sintetičkih i javnih podataka; ne trguje i ne pomera novac.',
  en: 'This is not financial advice. Kasica only reports, using synthetic and public data; it never trades or moves money.',
} as const;

/** Both languages, always. */
export const DISCLAIMER_BOTH = `${DISCLAIMER.sr} / ${DISCLAIMER.en}`;

export const DATA_NOT_ADVICE = {
  sr: 'Analiza podataka, ne investicioni savet.',
  en: 'Data analysis, not investment advice.',
} as const;
