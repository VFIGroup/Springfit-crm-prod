import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'
import { RANGES } from './chartTheme'


/** Brand chips: All brands, then every brand from the lead config. */
export function BrandFilter({ brands, value, onChange }) {
  const options = [{ key: '', label: 'All brands' }, ...brands]
  return (
    <div role="group" aria-label="Brand" className="flex flex-wrap gap-2">
      {options.map((brand) => {
        const selected = brand.key === value
        return (
          <button
            key={brand.key || 'all'}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(brand.key)}
            className={cn(
              'h-10 cursor-pointer rounded-full border px-4 text-[0.8125rem] font-semibold transition-colors',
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

/** Today / 7 / 30 / 90 days. */
export function RangeSwitch({ value, onChange }) {
  return (
    <div role="group" aria-label="Date range" className="flex gap-1 rounded-control border border-line bg-surface p-1 shadow-xs">
      {RANGES.map((range) => {
        const selected = range.id === value
        return (
          <button
            key={range.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(range.id)}
            className={cn(
              'h-9 cursor-pointer rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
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
