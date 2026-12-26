import { categoryEmoji } from './category-emoji';
import { ASTRA_PREVIEW } from '../shell/astra-preview';

/**
 * A category's emoji, drawn monochrome in the text colour (self-hosted Noto Emoji). A stored icon
 * is real text. With `name`, a category without one gets a fitting emoji drawn by CSS from
 * `data-emoji` (display only: not stored, not in the text content, not announced); without
 * `name`, an empty icon draws nothing (e.g. the live preview in the editor).
 */
export function CategoryIcon({ icon, name }: { icon: string | null; name?: string }) {
  if (
    ASTRA_PREVIEW &&
    name &&
    /^\s*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3)/u.test(name)
  )
    return null;
  const stored = icon?.trim();
  if (stored)
    return (
      <span className="emoji cat-icon" aria-hidden="true">
        {icon}
      </span>
    );
  return name === undefined ? null : (
    <span className="emoji cat-icon" aria-hidden="true" data-emoji={categoryEmoji(name)} />
  );
}
