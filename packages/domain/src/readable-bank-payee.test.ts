import { describe, expect, it } from 'vitest';
import { cleanBankPayee, readableBankPayee } from './assignment-rules';

describe('readableBankPayee (F5)', () => {
  it.each([
    ['AT 7,00 POS 20.12.26 11:00 K2, GARAGE MUSTERPLATZ 1010 WIEN', 'GARAGE MUSTERPLATZ'],
    ['AT 7,00 POS 20.12.26 11:00 K2, GARAGE MUSTERPLATZ 1010 WIEN,', 'GARAGE MUSTERPLATZ'],
    ['AT 1.234,56 POS 01.02.2026 09:05 K12, MÖBEL BEISPIEL 8010 GRAZ', 'MÖBEL BEISPIEL'],
    [
      'DE 33,10 POS 09.10.26 09:12 K2, MUSTERMARKT SAGT DANKE 80331 MUENCHEN',
      'MUSTERMARKT SAGT DANKE',
    ],
    ['at 7,00 pos 20.12.26 11:00 k2, garage muster 1010 wien', 'garage muster'],
    ['AT  7,00  POS 20.12.26  11:00 K2,  GARAGE   MUSTER  A-1010 WIEN', 'GARAGE MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00:33 K2, GARAGE MUSTER 0012 1010 WIEN', 'GARAGE MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00, GARAGE MUSTER', 'GARAGE MUSTER'],
    ['AT 7,00 POS 20.12.26, GARAGE MUSTER', 'GARAGE MUSTER'],
    ['AT 7,00 POS K2, GARAGE MUSTER 1010 WIEN', 'GARAGE MUSTER'],
    ['AT 7,00 NFC 20.12.26 11:00 K2, GARAGE MUSTER 1010 WIEN', 'GARAGE MUSTER'],
    ['AT 100,00 ATM 20.12.26 11:00 K2, MUSTERBANK FOYER 1010 WIEN', 'MUSTERBANK FOYER'],
    ['BANKOMAT 20.12. 11:00 MUSTERBANK FOYER 1010 WIEN', 'MUSTERBANK FOYER'],
    ['POS 20.12.26 UM 11:00 K2 KIOSK MUSTER 4020 LINZ', 'KIOSK MUSTER'],
    ['KIOSK MUSTER 4711 0012 K1 11.03.UM 18:04,', 'KIOSK MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00 K2, 1234567 KIOSK MUSTER 1010 WIEN', 'KIOSK MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00 K2, STUDIO 54 1010 WIEN', 'STUDIO 54'],
    ['AT 7,00 POS 20.12.26 11:00 K2, SUMUP *CAFE MUSTER 1010 WIEN', 'CAFE MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00 K2, CAFE MUSTER//WIEN/AT', 'CAFE MUSTER'],
    ['AT 7,00 POS 20.12.26 11:00 K2, CAFE MUSTER XXXX1234 1010 WIEN', 'CAFE MUSTER'],
  ])('%s', (raw, name) => {
    expect(readableBankPayee(raw)).toBe(name);
    expect(readableBankPayee(name)).toBe(name);
  });

  it.each([
    'Musterladen',
    'Hausverwaltung Muster 4711',
    'Miete 10.2026 Musterweg 12, 1010 Wien',
    'Strom 01.10.26 bis 31.10.26',
    'PAYPAL *Kino Beispiel 1234567',
    'POS Systeme Muster GmbH',
    'AT 12 Studio',
    'Bankomat',
    // Nothing sensible left: the raw text stays.
    'AT 100,00 ATM 20.12.26 11:00 K2, 1010 WIEN',
    'AT 7,00 POS 20.12.26 11:00 K2,',
    'AT 7,00 POS 20.12.26 11:00 K2, 0012 4711',
    '  zwei  Wörter ',
    '',
  ])('leaves "%s" unchanged', (raw) => {
    expect(readableBankPayee(raw)).toBe(raw);
  });

  it('also reads the text after the stored payee cleanup removed its date', () => {
    const raw = 'AT 7,00 POS 20.12.26 11:00 K2, GARAGE MUSTER 1010 WIEN';
    expect(readableBankPayee(cleanBankPayee(null, raw))).toBe('GARAGE MUSTER');
  });
});
