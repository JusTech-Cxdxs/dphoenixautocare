import { getVehicleColourSuggestions } from '@/lib/actions/workshop';
import { COLOUR_MAX, COMMON_VEHICLE_COLOURS } from '@/lib/vehicle-colours';

/**
 * The vehicle's colour, optional: type it, or pick a suggestion (colours
 * already recorded in this organisation, most used first, then the common
 * ones). Saved tidied ("silver" → "Silver"); blank leaves it unrecorded.
 */
export async function VehicleColourField({ id, defaultValue }: { id: string; defaultValue?: string | null }) {
  const suggestions = await getVehicleColourSuggestions().catch(() => [...COMMON_VEHICLE_COLOURS]);
  const listId = `${id}-suggestions`;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">
        Colour <span className="font-normal text-[var(--ejo-text-muted)]">(optional)</span>
      </label>
      <input
        id={id}
        name="colour"
        list={listId}
        maxLength={COLOUR_MAX}
        autoComplete="off"
        defaultValue={defaultValue ?? ''}
        placeholder="e.g. Silver"
        className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
      />
      <datalist id={listId} data-testid="colour-suggestions">
        {suggestions.map((c) => <option key={c} value={c} />)}
      </datalist>
    </div>
  );
}
