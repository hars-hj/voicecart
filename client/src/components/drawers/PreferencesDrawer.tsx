import { memo, useState, type FormEvent } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { cartActions, type PreferenceKey } from '../../services/cartActions';
import { useVoiceCartStore } from '../../store/useVoiceCartStore';
import { formatInr } from '../../utils/productDisplay';
import { DrawerShell } from './DrawerShell';

const PREF_META: Array<{
  key: PreferenceKey;
  label: string;
  placeholder: string;
}> = [
  { key: 'diet', label: 'Dietary preference', placeholder: 'veg or non_veg' },
  {
    key: 'brand_preference',
    label: 'Preferred brands',
    placeholder: 'e.g. Annapurna, DairyBest'
  },
  {
    key: 'avoided_ingredients',
    label: 'Avoided ingredients',
    placeholder: 'e.g. peanuts, palm oil'
  },
  {
    key: 'default_pack_size',
    label: 'Default pack size',
    placeholder: 'e.g. 5 kg, family pack'
  }
];

function formatPrefValue(val: unknown): string {
  if (Array.isArray(val)) return val.map(String).join(', ');
  if (val === 'non_veg') return 'Non-vegetarian';
  if (val === 'veg') return 'Vegetarian';
  return String(val ?? '');
}

export const PreferencesDrawer = memo(function PreferencesDrawer() {
  const activeDrawer = useVoiceCartStore((s) => s.activeDrawer);
  const closeDrawer = useVoiceCartStore((s) => s.closeDrawer);
  const budget = useVoiceCartStore((s) => s.shoppingState.budget);
  const preferences = useVoiceCartStore((s) => s.shoppingState.preferences);
  const instructions = useVoiceCartStore((s) => s.shoppingState.instructions);
  const budgetBusy = useVoiceCartStore((s) => Boolean(s.busyActionKeys.budget));
  const instructionsBusy = useVoiceCartStore((s) => Boolean(s.busyActionKeys.instructions));

  const open = activeDrawer === 'preferences';
  const [budgetDraft, setBudgetDraft] = useState('');
  const [prefKey, setPrefKey] = useState<PreferenceKey>('brand_preference');
  const [prefValue, setPrefValue] = useState('');
  const [instructionDraft, setInstructionDraft] = useState('');

  const handleSaveBudget = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseFloat(budgetDraft.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    setBudgetDraft('');
    void cartActions.setBudget(parsed);
  };

  const handleSavePreference = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = prefValue.trim();
    if (!trimmed) return;
    setPrefValue('');
    const value =
      prefKey === 'brand_preference' || prefKey === 'avoided_ingredients'
        ? trimmed
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : trimmed;
    void cartActions.savePreference(prefKey, value);
  };

  const handleAddInstruction = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = instructionDraft.trim();
    if (!trimmed) return;
    setInstructionDraft('');
    void cartActions.saveInstruction(trimmed);
  };

  const selectedMeta = PREF_META.find((m) => m.key === prefKey) || PREF_META[1];

  return (
    <DrawerShell
      open={open}
      title="Preferences & Rules"
      subtitle="Changes sync instantly with the voice assistant"
      onClose={closeDrawer}
    >
      <div className="space-y-6">
        {/* Budget */}
        <section aria-label="Budget limit" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Budget</h3>
            {budget !== null ? (
              <button
                type="button"
                disabled={budgetBusy}
                onClick={() => void cartActions.clearBudget()}
                className="text-xs font-medium text-danger hover:underline disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-danger"
              >
                Clear budget
              </button>
            ) : null}
          </div>

          <p className="tabular-nums text-xs text-ink-muted">
            Current limit:{' '}
            <span className="font-semibold text-ink">
              {budget !== null ? formatInr(budget) : 'Uncapped'}
            </span>
          </p>

          <form onSubmit={handleSaveBudget} className="flex items-center gap-2">
            <input
              id="prefs-budget-input"
              name="budget_amount"
              type="number"
              min="1"
              step="1"
              value={budgetDraft}
              onChange={(e) => setBudgetDraft(e.target.value)}
              placeholder={budget !== null ? `Update (₹${budget})` : 'Enter budget in ₹'}
              className="tabular-nums min-w-0 flex-1 rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
            />
            <button
              type="submit"
              disabled={budgetBusy || !budgetDraft.trim()}
              className="shrink-0 rounded-lg bg-botanical px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
            >
              Save
            </button>
          </form>
        </section>

        <div className="border-t border-stone" />

        {/* Structured preferences */}
        <section aria-label="Shopping preferences" className="space-y-3">
          <h3 className="text-sm font-semibold text-ink">Preferences</h3>

          <ul className="space-y-2">
            {PREF_META.map(({ key, label }) => {
              const hasValue =
                preferences && Object.prototype.hasOwnProperty.call(preferences, key);
              if (!hasValue) return null;
              return (
                <li
                  key={key}
                  className="flex items-start justify-between gap-2 rounded-lg border border-stone bg-alabaster px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-medium text-ink-muted">{label}</p>
                    <p className="mt-0.5 break-words text-sm font-medium text-ink">
                      {formatPrefValue(preferences[key])}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${label}`}
                    onClick={() => void cartActions.removePreference(key)}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-2 focus-visible:outline-danger"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>

          {!PREF_META.some(
            ({ key }) =>
              preferences && Object.prototype.hasOwnProperty.call(preferences, key)
          ) ? (
            <p className="text-xs text-ink-muted">No saved preferences yet.</p>
          ) : null}

          <form onSubmit={handleSavePreference} className="space-y-2 pt-1">
            <select
              id="prefs-key-select"
              name="preference_key"
              value={prefKey}
              onChange={(e) => {
                setPrefKey(e.target.value as PreferenceKey);
                setPrefValue('');
              }}
              className="w-full rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink focus:border-botanical focus:bg-surface focus:outline-none"
            >
              {PREF_META.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2">
              {prefKey === 'diet' ? (
                <select
                  id="prefs-diet-select"
                  name="diet_value"
                  value={prefValue}
                  onChange={(e) => setPrefValue(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink focus:border-botanical focus:bg-surface focus:outline-none"
                >
                  <option value="">Choose diet...</option>
                  <option value="veg">Vegetarian</option>
                  <option value="non_veg">Non-vegetarian</option>
                </select>
              ) : (
                <input
                  id="prefs-value-input"
                  name="preference_value"
                  type="text"
                  value={prefValue}
                  onChange={(e) => setPrefValue(e.target.value)}
                  placeholder={selectedMeta.placeholder}
                  className="min-w-0 flex-1 rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
                />
              )}

              <button
                type="submit"
                disabled={!prefValue.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-botanical px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Save
              </button>
            </div>
          </form>
        </section>

        <div className="border-t border-stone" />

        {/* Standing instructions */}
        <section aria-label="Standing instructions" className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Standing instructions</h3>
            {instructions.length > 0 ? (
              <button
                type="button"
                disabled={instructionsBusy}
                onClick={() => void cartActions.clearInstructions()}
                className="inline-flex items-center gap-1 text-xs font-medium text-danger hover:underline disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-danger"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Clear all
              </button>
            ) : null}
          </div>

          {instructions.length === 0 ? (
            <p className="text-xs text-ink-muted">No standing instructions saved.</p>
          ) : (
            <ul className="space-y-2">
              {instructions.map((text, idx) => (
                <li
                  key={`${text}-${idx}`}
                  className="rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink"
                >
                  {text}
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={handleAddInstruction} className="flex items-center gap-2">
            <input
              id="prefs-instruction-input"
              name="instruction"
              type="text"
              value={instructionDraft}
              onChange={(e) => setInstructionDraft(e.target.value)}
              placeholder="Add a standing instruction..."
              className="min-w-0 flex-1 rounded-lg border border-stone bg-alabaster px-3 py-2 text-sm text-ink placeholder:text-ink-muted focus:border-botanical focus:bg-surface focus:outline-none"
            />
            <button
              type="submit"
              disabled={instructionsBusy || !instructionDraft.trim()}
              className="shrink-0 rounded-lg bg-botanical px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-botanical-hover disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-botanical"
            >
              Add
            </button>
          </form>
        </section>
      </div>
    </DrawerShell>
  );
});
