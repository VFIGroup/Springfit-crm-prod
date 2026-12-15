import { Select } from '../../components/ui/Select'

/**
 * "Which column holds what?": one row per field of ours, with a choice of the file's columns
 * (each showing a sample value from the first data row).
 */
export function ColumnMapper({ fields, header, sample, mapping, onChange }) {
  const columns = header.map((name, index) => ({
    index,
    label: `${name || `Column ${index + 1}`}${sample?.[index] ? ` (${String(sample[index]).slice(0, 24)})` : ''}`,
  }))
  return (
    <div className="grid gap-x-5 gap-y-3 sm:grid-cols-2">
      {fields.map((field) => (
        <label key={field.key} className="flex flex-col gap-1.5">
          <span className="text-[0.8125rem] font-semibold">
            {field.label}
            {field.required && <span className="text-rose-ink"> *</span>}
          </span>
          <Select
            value={mapping[field.key] ?? ''}
            onChange={(event) => onChange({ ...mapping, [field.key]: event.target.value === '' ? undefined : Number(event.target.value) })}
            className="h-11 text-[0.84375rem]"
            aria-invalid={field.required && mapping[field.key] === undefined ? true : undefined}
          >
            <option value="">Not in this file</option>
            {columns.map((column) => (
              <option key={column.index} value={column.index}>{column.label}</option>
            ))}
          </Select>
        </label>
      ))}
    </div>
  )
}
