import { expect, it } from 'vitest';
import { typedOver } from './category-picker';

it('typing after or before the shown category starts a new search (sync finding F11)', () => {
  expect(typedOver('Beispiel Essen', 'Beispiel EssenA')).toBe('A');
  expect(typedOver('Beispiel Essen', 'ABeispiel Essen')).toBe('A');
  expect(typedOver('Beispiel Essen', 'Beispiel EssenAuto')).toBe('Auto');
});

it('deleting, editing inside the name and typing while searching stay as typed', () => {
  expect(typedOver('Beispiel Essen', 'Beispiel Esse')).toBe('Beispiel Esse');
  expect(typedOver('Beispiel Essen', 'Beispiel xEssen')).toBe('Beispiel xEssen');
  expect(typedOver(null, 'Aut')).toBe('Aut');
  expect(typedOver('', 'A')).toBe('A');
});
