import { useHistoryImports } from '../../../api/chatHistory'
import { PageHeader } from '../../../components/PageHeader'
import { useUrlParams } from '../../../hooks/useUrlParams'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { HistoryChats } from './HistoryChats'
import { HistoryImportDetail } from './HistoryImportDetail'
import { HistoryImports } from './HistoryImports'

const TABS = [
  { key: 'import', label: 'Import chat history' },
  { key: 'chats', label: 'Imported chats' },
]
const NO_FILTERS = { page: 1, limit: 1 }

/**
 * WhatsApp → Settings: old ConvertWay chats, brought in from its CSV exports. Super Admin and
 * Developer only. The tab, the open import and the open chat are in the URL.
 */
export function WhatsAppSettingsPage() {
  const [params, update] = useUrlParams({ keepPage: ['import', 'chat'] })
  const tab = params.get('tab') === 'chats' ? 'chats' : 'import'
  const importId = params.get('import')
  // Only for the brands' names here; the list asks for its own page.
  const brands = useHistoryImports(NO_FILTERS).data?.brands ?? []
  const goTo = (key) => update({ tab: key === 'import' ? null : key, import: null, chat: null, q: null, brand: null, page: null })

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="WhatsApp settings" eyebrow="Old ConvertWay chats, per brand. Importing never sends a message." />
      <div role="tablist" aria-label="WhatsApp settings" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-control border border-line bg-surface p-1 shadow-xs scrollbar-thin">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => goTo(item.key)}
            className={cn(
              'flex h-9 flex-none cursor-pointer items-center rounded-[10px] px-3.5 text-[0.8125rem] font-semibold whitespace-nowrap transition-colors',
              focusRing,
              tab === item.key ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      {tab === 'chats' ? (
        <HistoryChats brands={brands} params={params} update={update} />
      ) : importId ? (
        <HistoryImportDetail key={importId} id={importId} brands={brands} onBack={() => update({ import: null })} />
      ) : (
        <HistoryImports brands={brands} params={params} update={update} />
      )}
    </div>
  )
}
