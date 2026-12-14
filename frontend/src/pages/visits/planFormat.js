import { useNavigate } from 'react-router'
import { useCreatePlan } from '../../api/visits'
import { useToast } from '../../components/toast/useToast'

/** Days of the week as the plans use them. */
export const WEEK = [
  { key: 'mon', label: 'Monday', short: 'Mon' },
  { key: 'tue', label: 'Tuesday', short: 'Tue' },
  { key: 'wed', label: 'Wednesday', short: 'Wed' },
  { key: 'thu', label: 'Thursday', short: 'Thu' },
  { key: 'fri', label: 'Friday', short: 'Fri' },
  { key: 'sat', label: 'Saturday', short: 'Sat' },
  { key: 'sun', label: 'Sunday', short: 'Sun' },
]

/**
 * Starts a new plan version (or opens the one already in the works) and goes to the editor.
 * `assignedTo` empty = for yourself.
 */
export function useStartPlan() {
  const create = useCreatePlan()
  const navigate = useNavigate()
  const toast = useToast()
  const start = (assignedTo) =>
    create.mutate(assignedTo ? { assignedTo } : {}, {
      onSuccess: (plan) => navigate(`/beat-plans/${plan.id}`),
      onError: (error) => {
        const openId = error.code === 'PLAN_OPEN' ? error.details.find((item) => item.field === 'planId')?.message : null
        if (openId) navigate(`/beat-plans/${openId}`)
        else toast.error('Couldn’t start the plan', error.message)
      },
    })
  return { start, busy: create.isPending, for: create.variables?.assignedTo ?? null }
}
