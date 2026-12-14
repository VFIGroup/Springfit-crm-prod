import { useState } from 'react'
import { useSaveVisitSettings } from '../../api/visits'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { useVisitLookups } from './visitFormat'

/** Super Admin: how far from a shop a check-in may be, and what counts as a short visit. */
export function VisitRulesDialog({ open, onClose }) {
  const { settings } = useVisitLookups()
  const save = useSaveVisitSettings()
  const toast = useToast()
  const [radius, setRadius] = useState(String(settings.checkInRadiusM))
  const [short, setShort] = useState(String(settings.shortVisitMinutes))
  const [errors, setErrors] = useState({})

  const submit = (event) => {
    event.preventDefault()
    save.mutate(
      { checkInRadiusM: Number(radius), shortVisitMinutes: Number(short) },
      {
        onSuccess: () => {
          toast.success('Visit rules saved')
          onClose()
        },
        onError: (error) => setErrors({ ...error.fieldErrors, form: error.message }),
      },
    )
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Visit rules"
      size="sm"
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="visit-rules" loading={save.isPending}>Save</Button>
        </>
      }
    >
      <form id="visit-rules" onSubmit={submit} className="flex flex-col gap-4">
        <FormField
          id="rule-radius"
          label="Check-in area (metres around the shop)"
          hint="A check-in further than this is flagged for the manager. 100 to 300 m suits most towns."
          error={errors.checkInRadiusM}
        >
          <Input id="rule-radius" type="number" min={25} max={5000} step={25} value={radius} onChange={(event) => setRadius(event.target.value)} data-autofocus />
        </FormField>
        <FormField id="rule-short" label="Short visit (minutes)" hint="Visits shorter than this are marked short." error={errors.shortVisitMinutes}>
          <Input id="rule-short" type="number" min={1} max={120} value={short} onChange={(event) => setShort(event.target.value)} />
        </FormField>
        {errors.form && <Alert>{errors.form}</Alert>}
      </form>
    </Dialog>
  )
}
