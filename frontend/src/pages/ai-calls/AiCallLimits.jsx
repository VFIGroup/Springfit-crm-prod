import { useId, useState } from 'react'
import { Button } from '../../components/ui/Button'
import { Card, CardHeader } from '../../components/ui/Card'
import { Input, Label } from '../../components/ui/Input'

// The same limits the server checks (ai-call.routes.js).
const FIELDS = [
  { key: 'delayMinutes', label: 'Wait for staff (minutes)', min: 5, max: 1440 },
  { key: 'startHour', label: 'Call from (hour, 24 h)', min: 9, max: 20 },
  { key: 'endHour', label: 'Call until (hour, 24 h)', min: 10, max: 21 },
  { key: 'maxPerDay', label: 'Most calls a day', min: 1, max: 500 },
  { key: 'maxMinutesPerMonth', label: 'Most minutes a month', min: 1, max: 20000 },
]

/** Limits for the calls the AI places. Calls it answers are never cut off by these. */
export function AiCallLimits({ limits, saving, onSave }) {
  const id = useId()
  const [values, setValues] = useState(limits)
  const changed = FIELDS.filter(({ key }) => Number(values[key]) !== limits[key])

  function submit(event) {
    event.preventDefault()
    onSave(Object.fromEntries(changed.map(({ key }) => [key, Number(values[key])])), 'The new limits apply from now on.')
  }

  return (
    <Card className="gap-4">
      <CardHeader
        title="Limits for calls by the AI"
        subtitle="For new enquiries only, at most 2 tries each, and never later than 7 days after the enquiry (TRAI). Incoming calls are not limited."
      />
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {FIELDS.map(({ key, label, min, max }) => (
            <div key={key} className="flex flex-col justify-end gap-2">
              <Label htmlFor={`${id}-${key}`}>{label}</Label>
              <Input
                id={`${id}-${key}`}
                type="number"
                inputMode="numeric"
                required
                min={min}
                max={max}
                step={1}
                className="h-10"
                value={values[key]}
                onChange={(event) => setValues({ ...values, [key]: event.target.value })}
              />
            </div>
          ))}
        </div>
        {changed.length > 0 && (
          <Button type="submit" size="sm" className="w-fit" loading={saving}>
            Save limits
          </Button>
        )}
      </form>
    </Card>
  )
}
