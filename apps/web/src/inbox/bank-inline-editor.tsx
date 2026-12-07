import { Check, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { CategoryCombobox } from '../ledger/category-picker';
import type { PickCategory } from '../ledger/capture-model';
import type { ComboOption } from '../ledger/combobox';

export const incomeOptionPrefix = 'income:';
export const transferOptionPrefix = 'transfer-account:';

export function bankIncomeOptions(types: readonly { id: string; name: string }[]): ComboOption[] {
  return types.map(({ id, name }) => ({
    id: incomeOptionPrefix + id,
    label: name,
    group: 'Zu verteilen · Einnahmeart',
    searchTerms: 'Zu verteilen Einnahmeart',
  }));
}

export function bankAccountOptions(
  accounts: readonly { id: string; name: string }[],
): ComboOption[] {
  return accounts.map(({ id, name }) => ({
    id: transferOptionPrefix + id,
    label: name,
    group: 'Konten',
    searchTerms: 'Umbuchung Konten',
  }));
}

export function isBankRowBackground(event: MouseEvent<HTMLTableRowElement>) {
  const target = event.target as Element;
  return (
    event.currentTarget.contains(target) &&
    !target.closest(
      'button, input, select, textarea, label, a, summary, dialog, [data-bank-editor]',
    )
  );
}

export function BankInlineEditor({
  value,
  hint,
  editing,
  disabled,
  categories,
  options,
  onOpen,
  onSelect,
}: {
  value: string;
  hint: string | undefined;
  editing: boolean;
  disabled: boolean;
  categories: readonly PickCategory[];
  options: readonly ComboOption[];
  onOpen: () => void;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="bank-inline-editor" data-bank-editor title={hint}>
      {editing && !disabled ? (
        <div className="bank-row-editor">
          <CategoryCombobox
            label="Kategorie"
            placeholder="Kategorie wählen"
            categories={categories}
            capturePicker
            overlayAvoid=".konten-inbox-safe-slot:has(.inbox-safe-action), .tabbar, .toast.is-open"
            allowCreate
            explicitTrailing
            trailing={options}
            selectedName={value}
            onSelect={onSelect}
          />
        </div>
      ) : (
        <button type="button" className="bank-inline-value" disabled={disabled} onClick={onOpen}>
          {value || 'Kategorie wählen'}
        </button>
      )}
      {value && (
        <button
          type="button"
          className="bank-inline-clear"
          aria-label="Zuordnung entfernen"
          title="Zuordnung entfernen"
          disabled={disabled}
          onClick={() => onSelect('')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function BankRowConfirm({
  payee,
  amount,
  locked,
  reason,
  onConfirm,
}: {
  payee: string;
  amount: string;
  locked: boolean;
  reason: string | undefined;
  onConfirm: () => void;
}) {
  return (
    <button
      type="button"
      className="kstatus-btn bank-row-confirm"
      aria-label={`Buchung bestätigen: ${payee} · ${amount}`}
      title={locked ? 'Buchung wird gespeichert.' : (reason ?? 'Buchung bestätigen')}
      disabled={locked || Boolean(reason)}
      onClick={onConfirm}
    >
      <Check size={16} aria-hidden="true" />
    </button>
  );
}
