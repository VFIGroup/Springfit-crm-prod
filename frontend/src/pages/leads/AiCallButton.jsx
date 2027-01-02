import { useAiCallOverview, usePlaceAiCall } from '../../api/aiCalls'
import { useAuth } from '../../auth/useAuth'
import { useConfirm } from '../../components/confirm/useConfirm'
import { SparkleIcon } from '../../components/icons'
import { useToast } from '../../components/toast/useToast'
import { Button } from '../../components/ui/Button'
import { P } from '../../constants/permissions'

/** "AI call": the AI rings this customer now. Only for `ai_call.manage`, once calls by the AI are live. */
export function AiCallButton({ lead }) {
  const { can } = useAuth()
  const allowed = can(P.AI_CALL_MANAGE) && lead.isOpen
  const overview = useAiCallOverview({ enabled: allowed, staleTime: 5 * 60_000 })
  const place = usePlaceAiCall()
  const confirm = useConfirm()
  const toast = useToast()
  const brand = overview.data?.brands.find((item) => item.key === lead.brand)
  if (!allowed || overview.data?.mode !== 'live' || !brand?.canCall) return null

  async function call() {
    const ok = await confirm({
      title: `Let the AI call ${lead.name}?`,
      body: `It rings them now from ${brand.number}, says it is ${brand.label}’s AI assistant, and asks what they need. The call costs money.`,
      confirmLabel: 'Call now',
    })
    if (!ok) return
    try {
      await place.mutateAsync(lead.id)
      toast.success('The AI is calling', `What ${lead.name} says appears under Calls when it ends.`)
    } catch (error) {
      toast.error('The AI didn’t call', error.message)
    }
  }

  return (
    <Button variant="ghost" size="sm" className="h-8 gap-1.5 rounded-lg" loading={place.isPending} onClick={call}>
      <SparkleIcon size={15} />
      AI call
    </Button>
  )
}
