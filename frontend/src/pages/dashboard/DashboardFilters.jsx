import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { BRANDS, RANGES } from '../../mocks/dashboard'

/** Brand chips: All brands / Springfit / Serta / Simmons Beautyrest. */
export function BrandFilter({ value, onChange }) {
  return (
    <div role="group" aria-label="Brand" className="flex flex-wrap gap-2">
      {BRANDS.map((brand) => {
        const selected = brand.id === value
        return (
          <button
            key={brand.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(brand.id)}
            className={cn(
              'h-11 cursor-pointer rounded-full border px-4.5 text-[0.84375rem] font-semibold transition-colors',
              focusRing,
              selected
                ? 'border-accent/33 bg-accent-tint text-accent-ink'
                : 'border-line bg-surface text-ink-2 hover:bg-page',
            )}
          >
            {brand.label}
          </button>
        )
      })}
    </div>
  )
}

/** Today / 7 days / 30 days switch. */
export function RangeSwitch({ value, onChange }) {
  return (
    <div
      role="group"
      aria-label="Date range"
      className="flex gap-1 rounded-control border border-line bg-surface p-1 shadow-xs"
    >
      {RANGES.map((range) => {
        const selected = range.id === value
        return (
          <button
            key={range.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(range.id)}
            className={cn(
              'h-10 cursor-pointer rounded-[10px] px-4 text-[0.84375rem] font-semibold transition-colors',
              focusRing,
              selected ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
            )}
          >
            {range.label}
          </button>
        )
      })}
    </div>
  )
}
