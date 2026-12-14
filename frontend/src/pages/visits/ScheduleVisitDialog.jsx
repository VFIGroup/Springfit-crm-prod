import { useState } from 'react'
import { useCreateVisit, useDealers, useFieldPeople } from '../../api/visits'
import { useToast } from '../../components/toast/useToast'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { FormField } from '../../components/ui/FormField'
import { Input } from '../../components/ui/Input'
import { Select } from '../../components/ui/Select'
import { Textarea } from '../../components/ui/Textarea'
import { addDays, dayLabel, placeLine, useVisitLookups } from './visitFormat'

/** A manager adds a visit for one of their field executives (they get a notification). */
export function ScheduleVisitDialog({ open, onClose, initial = {} }) {
  const { config, today } = useVisitLookups()
  const people = useFieldPeople()
  const [form, setForm] = useState({
    assignedTo: initial.assignedTo ?? '',
    dealerId: initial.dealerId ?? '',
    plannedDate: initial.plannedDate && initial.plannedDate >= today ? initial.plannedDate : today,
    purpose: 'routine',
    note: '',
  })
  const dealers = useDealers({ view: 'map' }, { enabled: open })
  const create = useCreateVisit()
  const toast = useToast()
  const [errors, setErrors] = useState({})
  const [problem, setProblem] = useState(null)
  const set = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }))

  // The person's own shops first, then everyone else's in your teams.
  const all = dealers.data?.dealers ?? []
  const theirs = all.filter((dealer) => dealer.assignedTo.some((person) => person.id === form.assignedTo))
  const others = all.filter((dealer) => !theirs.includes(dealer))

  const save = (event) => {
    event.preventDefault()
    setErrors({})
    setProblem(null)
    create.mutate(
      { ...form, note: form.note.trim() || undefined },
      {
        onSuccess: (visit) => {
          toast.success('Visit added', `${visit.dealer.name} · ${visit.assignedTo?.name} · ${dayLabel(visit.plannedDate, today)}`)
          onClose()
        },
        onError: (error) => {
          setErrors(error.fieldErrors ?? {})
          setProblem(error.message)
        },
      },
    )
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Schedule a visit"
      description="The executive is notified and sees it on their day."
      busy={create.isPending}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="schedule-visit" loading={create.isPending} disabled={!form.assignedTo || !form.dealerId}>
            Add visit
          </Button>
        </>
      }
    >
      <form id="schedule-visit" onSubmit={save} className="flex flex-col gap-3.5">
        <FormField id="visit-person" label="Field executive" error={errors.assignedTo}>
          <Select id="visit-person" value={form.assignedTo} onChange={set('assignedTo')} data-autofocus>
            <option value="">Choose a person</option>
            {(people.data ?? []).map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
                {person.team ? ` · ${person.team.name}` : ''}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField id="visit-shop" label="Shop" error={errors.dealerId}>
          <Select id="visit-shop" value={form.dealerId} onChange={set('dealerId')}>
            <option value="">{dealers.isPending ? 'Loading shops…' : 'Choose a shop'}</option>
            {theirs.length > 0 && (
              <optgroup label="Their shops">
                {theirs.map((dealer) => (
                  <option key={dealer.id} value={dealer.id}>
                    {dealer.name}
                    {placeLine(dealer) ? ` · ${placeLine(dealer)}` : ''}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label={theirs.length > 0 ? 'Other shops' : 'Shops'}>
              {others.map((dealer) => (
                <option key={dealer.id} value={dealer.id}>
                  {dealer.name}
                  {placeLine(dealer) ? ` · ${placeLine(dealer)}` : ''}
                </option>
              ))}
            </optgroup>
          </Select>
        </FormField>
        <div className="grid gap-3.5 sm:grid-cols-2">
          <FormField id="visit-day" label="Day" error={errors.plannedDate}>
            <Input id="visit-day" type="date" value={form.plannedDate} min={today} max={addDays(today, 90)} onChange={set('plannedDate')} />
          </FormField>
          <FormField id="visit-purpose" label="Purpose">
            <Select id="visit-purpose" value={form.purpose} onChange={set('purpose')}>
              {(config?.purposes ?? [{ key: 'routine', label: 'Routine visit' }]).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
          </FormField>
        </div>
        <FormField id="visit-note" label="Note for the executive (optional)" error={errors.note}>
          <Textarea id="visit-note" rows={2} maxLength={500} value={form.note} onChange={set('note')} placeholder="e.g. Collect the December order" />
        </FormField>
        {problem && <Alert>{problem}</Alert>}
      </form>
    </Dialog>
  )
}
