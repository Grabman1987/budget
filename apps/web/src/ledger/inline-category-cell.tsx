import { useLayoutEffect, useMemo, useRef } from 'react';
import type { PickCategory } from './capture-model';
import { CategoryCombobox } from './category-picker';

/**
 * The register's category cell while it is edited (sync finding F27). Typing only filters; Enter
 * or a click on an option saves. Esc, Tab and a click elsewhere leave the booking as it was.
 */
export function InlineCategoryCell({
  label,
  categories,
  groups,
  noneLabel = 'ohne Kategorie',
  selectedName,
  onSelect,
  onCreate,
  onClose,
}: {
  label: string;
  categories: readonly { id: string; name: string; groupId: string | null }[];
  groups: readonly { id: string; name: string }[];
  /** The choice that clears the category; outside the budget nothing is missing (F26). */
  noneLabel?: string | undefined;
  selectedName: string;
  onSelect: (categoryId: string | null) => void;
  onCreate: () => void;
  /** `restoreFocus`: the keyboard or the pick ended the edit, so the cell takes the focus back. */
  onClose: (restoreFocus: boolean) => void;
}) {
  const cell = useRef<HTMLDivElement>(null);
  // Opened by the owner's click or key on the cell; before the next key can reach a shortcut.
  useLayoutEffect(() => cell.current?.querySelector('input')?.focus(), []);
  const none = useMemo(() => [{ id: '', label: noneLabel }], [noneLabel]);
  const options = useMemo(() => {
    const pick = (c: { id: string; name: string }, group: string): PickCategory => ({
      id: c.id,
      name: c.name,
      group,
      cls: null,
      kind: '',
      availableCents: null,
      hidden: false,
    });
    return [
      ...groups.flatMap((g) =>
        categories.filter((c) => c.groupId === g.id).map((c) => pick(c, g.name)),
      ),
      ...categories.filter((c) => !c.groupId).map((c) => pick(c, 'Ohne Gruppe')),
    ];
  }, [categories, groups]);
  return (
    <div
      ref={cell}
      className="kinline kinline-category"
      onKeyDownCapture={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onClose(false);
      }}
    >
      <CategoryCombobox
        label={label}
        categories={options}
        leading={none}
        capturePicker
        commitOnBlur={false}
        allowCreate
        onCreate={onCreate}
        selectedName={selectedName}
        onSelect={(id) => {
          onSelect(id || null);
          onClose(true);
        }}
      />
    </div>
  );
}
