import { useSignOut } from '../../../api/activity'
import { useConfirm } from '../../../components/confirm/useConfirm'
import { useToast } from '../../../components/toast/useToast'
import { plural } from '../../../lib/format'

/** Sign one device, or all of a person's devices, out, after asking. */
export function useSignOutFlow() {
  const confirm = useConfirm()
  const toast = useToast()
  const signOut = useSignOut()
  return {
    pending: signOut.isPending,
    async device(session, personName) {
      const done = await confirm({
        title: `Sign ${personName} out of ${session.device || 'this device'}?`,
        body: 'That device has to sign in again. Their other devices stay signed in.',
        confirmLabel: 'Sign out',
        tone: 'danger',
        action: () => signOut.mutateAsync({ sessionId: session.id }),
      })
      if (done) toast.success('Device signed out')
    },
    async everywhere(userId, personName, count) {
      const done = await confirm({
        title: `Sign ${personName} out everywhere?`,
        body: `All ${plural(count, 'device')} have to sign in again. Their password doesn’t change: to lock them out, deactivate the account in Users.`,
        confirmLabel: 'Sign out everywhere',
        tone: 'danger',
        action: () => signOut.mutateAsync({ userId }),
      })
      if (done) toast.success('Signed out of every device')
    },
  }
}
