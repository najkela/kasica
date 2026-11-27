import { describe, expect, it } from 'vitest';
import { inDomain, normalize } from '../src/agents/chat.js';
import { detectQuestionLang, hasCyrillic, toCyrillic, toLatin } from '../src/agents/script.js';

describe('Serbian Cyrillic ↔ Latin for chat', () => {
  it('transliterates every Cyrillic letter, including љ, њ, џ, ђ, ћ, ч, ш, ж', () => {
    expect(toLatin('Љиљана Његош џем ђак ћуфте чај шума жаба')).toBe('Ljiljana Njegoš džem đak ćufte čaj šuma žaba');
    expect(toLatin('ЉУБАВ ЊИВА')).toBe('LJUBAV NJIVA');
  });

  it('writes Latin back as Cyrillic (digraphs as one letter) and keeps names, tickers, currencies and URLs in Latin', () => {
    expect(toCyrillic('Ljiljana, Njegoš, džem, Đak')).toBe('Љиљана, Његош, џем, Ђак');
    expect(toCyrillic('Kupovina KO od 300 USD kod XTB košta 1,5 USD; Raiffeisen banka a.d. Beograd je licenciran.')).toBe(
      'Куповина KO од 300 USD код XTB кошта 1,5 USD; Raiffeisen banka a.d. Beograd је лиценциран.',
    );
    expect(toCyrillic('Ilirika i Kapital RS, P/L, EMA55, https://www.xtb.com/int')).toBe('Ilirika и Kapital RS, P/L, EMA55, https://www.xtb.com/int');
    expect(toCyrillic('Zelene su TSLA, KO, JNJ, AAPL i V. Vidimo.')).toBe('Зелене су TSLA, KO, JNJ, AAPL и V. Видимо.');
  });

  it('domain detection works on Cyrillic questions', () => {
    expect(normalize('Колико могу да уштедим?')).toBe('koliko mogu da ustedim?');
    expect(inDomain('budget', 'Колико могу да уштедим до краја месеца?')).toBe(true);
    expect(inDomain('brokers', 'Који брокер је најјефтинији?')).toBe(true);
    expect(inDomain('opportunities', 'Које акције су зелене?')).toBe(true);
    expect(inDomain('portfolio', 'Како стоји мој портфолио?')).toBe(true);
    expect(inDomain('brokers', 'Колико мој портфолио?')).toBe(false);
  });

  it('detects the language and script of a question', () => {
    expect(hasCyrillic('Здраво')).toBe(true);
    expect(detectQuestionLang('Колико?', 'en')).toEqual({ lang: 'sr', cyrillic: true });
    expect(detectQuestionLang('How much can I save this month?', 'sr')).toEqual({ lang: 'en', cyrillic: false });
    expect(detectQuestionLang('A koliko kod drugog brokera?', 'en')).toEqual({ lang: 'sr', cyrillic: false });
    expect(detectQuestionLang('XTB?', 'sr')).toEqual({ lang: 'sr', cyrillic: false });
  });
});

describe('follow-up detection', () => {
  it('recognises questions that point back to the conversation, in Latin and Cyrillic', async () => {
    const { looksLikeFollowUp } = await import('../src/agents/chat.js');
    expect(looksLikeFollowUp('A koliko kod drugog?')).toBe(true);
    expect(looksLikeFollowUp('А колико код другог?')).toBe(true);
    expect(looksLikeFollowUp('What about the other one?')).toBe(true);
    expect(looksLikeFollowUp('Kakvo je vreme sutra?')).toBe(false);
    expect(looksLikeFollowUp('Zdravo!')).toBe(false);
  });
});

describe('chat disclaimer', () => {
  it('a disclaimer the model wrote itself is removed; code appends it exactly once', async () => {
    const { withDisclaimer } = await import('../src/agents/chat.js');
    const out = withDisclaimer(
      'Ostalo vam je 10 RSD. Ovo nije finansijski savet — Kasica samo izveštava na osnovu sintetičkih i javnih podataka. Možete pitati i: „Šta dalje?”',
    );
    expect(out.match(/Ovo nije finansijski savet/g)).toHaveLength(1);
    expect(out).toMatch(/^Ostalo vam je 10 RSD\. Možete pitati i: „Šta dalje\?”\n\n/);
  });
});
