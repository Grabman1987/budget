/** Route seeds and shapes shared by the design screenshot and audit scripts. */
export const seeds = [
  '/',
  '/erfassen',
  '/plan/monat',
  '/plan/jahr',
  '/plan/erwartet',
  '/plan/prognose',
  '/plan/sparziele',
  '/konten',
  '/konten/buchungen',
  '/konten/pruefen',
  '/konten/kontakte',
  '/konten/abgleichen',
  '/vermoegen',
  '/vermoegen/nettovermoegen',
  '/vermoegen/portfolio',
  '/vermoegen/schulden',
  '/reports',
  '/einstellungen',
  '/suche',
  '/monatsabschluss/2026-08',
  '/dev/bauteile',
  '/dev/diagramme',
];

/** One screenshot per route shape: ids, months and codes collapse to a placeholder. */
export function shape(path: string): string {
  const [pathname = '', query = ''] = path.split('?');
  const view = new URLSearchParams(query);
  const kept = ['darstellung', 'ansicht', 'tab', 'register']
    .filter((key) => view.has(key))
    .map((key) => `${key}=${view.get(key)}`);
  const collapsed = pathname
    .split('/')
    .map((part, index, parts) => {
      const parent = parts[index - 1];
      if (/^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(part) || /^\d{4}-\d{2}(-\d{2})?$/.test(part))
        return '$';
      if (
        ['envelope', 'instrument', 'sparplan', 'kontakte', 'pruefen', 'erwartet'].includes(
          parent ?? '',
        ) &&
        part !== 'einnahmen'
      )
        return '$';
      if (parent === 'konten' && !['buchungen', 'pruefen', 'kontakte', 'abgleichen'].includes(part)) return '$';
      if (['sparziele', 'kategorien', 'regelwerk'].includes(parent ?? '')) return '$';
      return part;
    })
    .join('/');
  return kept.length ? `${collapsed}?${kept.join('&')}` : collapsed;
}

