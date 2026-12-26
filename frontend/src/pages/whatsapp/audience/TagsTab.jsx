import { useState } from 'react'
import { useAudienceTags, useCreateTag, useUpdateTag } from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { SearchField } from '../../../components/SearchField'
import { AlertIcon, PencilIcon, PlusIcon, TagIcon } from '../../../components/icons'
import { useToast } from '../../../components/toast/useToast'
import { Button } from '../../../components/ui/Button'
import { Card } from '../../../components/ui/Card'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { Dialog } from '../../../components/ui/Dialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { TONE_CLASSES } from '../../../constants/tones'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDate } from '../../../lib/format'
import { focusRing } from '../../../lib/styles'
import { TagPill } from './audienceBits'
import { cellClass, headClass, labelsFrom, number } from './audienceFormat'

const COLOR_NAMES = { lavender: 'Lavender', sky: 'Sky', peach: 'Peach', mint: 'Mint', rose: 'Rose', neutral: 'Grey', sun: 'Sun' }

function TagDialog({ open, onClose, tag, brand, config }) {
  const toast = useToast()
  const create = useCreateTag()
  const update = useUpdateTag()
  const [form, setForm] = useState({ name: tag?.name ?? '', color: tag?.color ?? 'lavender', description: tag?.description ?? '', brand: tag?.brand ?? brand ?? '' })
  const [error, setError] = useState(null)
  const busy = create.isPending || update.isPending
  const colors = config?.tagColors ?? Object.keys(COLOR_NAMES)

  async function save() {
    setError(null)
    try {
      if (tag) await update.mutateAsync({ id: tag.id, name: form.name.trim(), color: form.color, description: form.description.trim() })
      else await create.mutateAsync({ brand: form.brand, name: form.name.trim(), color: form.color, description: form.description.trim() || undefined })
      toast.success(tag ? 'Tag saved' : 'Tag created', form.name.trim())
      onClose()
    } catch (saveError) {
      setError(saveError.message)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      dismissOnBackdrop={false}
      title={tag ? 'Edit tag' : 'New tag'}
      description={tag ? 'Renaming changes it on every contact that has it.' : 'Tags belong to one brand. Use them to group contacts and in segment conditions.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!form.name.trim() || !form.brand}>{tag ? 'Save' : 'Create tag'}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <span role="alert" className="rounded-control bg-rose px-4 py-3 text-[0.84375rem] font-medium text-rose-ink">{error}</span>}
        {!tag && (
          <FormField id="tag-brand" label="Brand">
            <Select id="tag-brand" value={form.brand} onChange={(event) => setForm({ ...form, brand: event.target.value })}>
              <option value="">Pick a brand</option>
              {(config?.brands ?? []).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </Select>
          </FormField>
        )}
        <FormField id="tag-name" label="Name">
          <Input id="tag-name" value={form.name} maxLength={40} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="For example: VIP, Showroom visit, Diwali 2026" data-autofocus />
        </FormField>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-[0.8125rem] font-semibold text-ink-2">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {colors.map((color) => (
              <button
                key={color}
                type="button"
                aria-pressed={form.color === color}
                onClick={() => setForm({ ...form, color })}
                className={cn('h-8 cursor-pointer rounded-full border-2 px-3 text-[0.78125rem] font-semibold', focusRing, TONE_CLASSES[color], form.color === color ? 'border-accent' : 'border-transparent')}
              >
                {COLOR_NAMES[color] ?? color}
              </button>
            ))}
          </div>
        </fieldset>
        <FormField id="tag-description" label="Description (optional)">
          <Input id="tag-description" value={form.description} maxLength={200} onChange={(event) => setForm({ ...form, description: event.target.value })} />
        </FormField>
        {form.name.trim() && (
          <span className="flex items-center gap-2 text-[0.8125rem] text-muted">
            Looks like <TagPill tag={{ name: form.name.trim(), color: form.color }} />
          </span>
        )}
      </div>
    </Dialog>
  )
}

export function TagsTab({ brand, config, params, update }) {
  const { can } = useAuth()
  const toast = useToast()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const q = useDebouncedValue(search.trim(), 300)
  const status = params.get('status') ?? 'active'
  const list = useAudienceTags({ brand: brand || undefined, status, q: q || undefined })
  const updateTag = useUpdateTag()
  const [editing, setEditing] = useState(null)
  const [archiving, setArchiving] = useState(null)
  const labels = labelsFrom(config)
  const manage = can(P.AUDIENCE_TAG_MANAGE)
  const tags = list.data?.tags ?? []

  async function setArchived(tag, archived) {
    try {
      await updateTag.mutateAsync({ id: tag.id, archived })
      toast.success(archived ? 'Tag archived' : 'Tag restored', archived ? 'Contacts keep it; it can’t be added to anyone new.' : tag.name)
      setArchiving(null)
    } catch (error) {
      toast.error('Couldn’t change the tag', error.message)
    }
  }

  return (
    <Card className="min-w-0 gap-4 px-0 pt-4 pb-3">
      <div className="flex flex-wrap items-center gap-2 px-5">
        <SearchField
          label="Search tags"
          placeholder="Tag name"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            update({ q: event.target.value })
          }}
          className="h-11 basis-60 [&_input]:text-[0.875rem]"
        />
        <Select variant="filter" aria-label="Status" value={status} onChange={(event) => update({ status: event.target.value === 'active' ? null : event.target.value })} className="h-11 text-[0.8125rem]" wrapperClassName="w-32">
          <option value="active">Active</option>
          <option value="archived">Archived</option>
          <option value="all">All</option>
        </Select>
        {manage && (
          <Button className="ml-auto h-11" onClick={() => setEditing('new')}>
            <PlusIcon size={18} /> New tag
          </Button>
        )}
      </div>

      {list.isError ? (
        <EmptyState icon={AlertIcon} tone="rose" title="Can’t load tags" description={list.error.message} />
      ) : list.data && tags.length === 0 ? (
        <EmptyState
          icon={TagIcon}
          title={q || status !== 'active' ? 'No tag matches' : 'No tags yet'}
          description="Tags are short labels for contacts (VIP, Showroom visit, Festive offer…). Add them on All contacts, from an import, or use them in segments."
          action={manage && <Button onClick={() => setEditing('new')}><PlusIcon size={18} /> New tag</Button>}
        />
      ) : (
        <div className="overflow-auto px-2 scrollbar-thin">
          <table aria-label="Tags" className="w-full min-w-[40rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
            <thead>
              <tr>
                <th scope="col" className={cn(headClass, 'pl-5')}>Tag</th>
                {!brand && <th scope="col" className={headClass}>Brand</th>}
                <th scope="col" className={headClass}>Description</th>
                <th scope="col" className={cn(headClass, 'text-right')}>Contacts</th>
                <th scope="col" className={headClass}>Created</th>
                {manage && <th scope="col" className={cn(headClass, 'pr-5 text-right')}><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody>
              {!list.data
                ? Array.from({ length: 4 }, (_, index) => (
                    <tr key={index}><td colSpan={6} className={cn(cellClass, 'px-5')}><Skeleton className="h-5 rounded-md" /></td></tr>
                  ))
                : tags.map((tag) => (
                    <tr key={tag.id} className="hover:bg-page">
                      <td className={cn(cellClass, 'pl-5')}>
                        <span className="flex items-center gap-2">
                          <TagPill tag={tag} />
                          {tag.archived && <span className="text-[0.75rem] text-muted">Archived</span>}
                        </span>
                      </td>
                      {!brand && <td className={cn(cellClass, 'text-ink-2')}>{labels.brand(tag.brand)}</td>}
                      <td className={cn(cellClass, 'max-w-72 truncate text-ink-2')}>{tag.description || '—'}</td>
                      <td className={cn(cellClass, 'text-right font-semibold tabular-nums')}>{number(tag.contacts)}</td>
                      <td className={cn(cellClass, 'text-ink-2')}>{formatDate(tag.createdAt)}</td>
                      {manage && (
                        <td className={cn(cellClass, 'pr-5')}>
                          <span className="flex justify-end gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setEditing(tag)} aria-label={`Edit ${tag.name}`}>
                              <PencilIcon size={15} /> Edit
                            </Button>
                            {tag.archived ? (
                              <Button size="sm" variant="ghost" onClick={() => setArchived(tag, false)}>Restore</Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => setArchiving(tag)}>Archive</Button>
                            )}
                          </span>
                        </td>
                      )}
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && <TagDialog open onClose={() => setEditing(null)} tag={editing === 'new' ? null : editing} brand={brand} config={config} />}
      <ConfirmDialog open={Boolean(archiving)} onClose={() => setArchiving(null)} onConfirm={() => setArchived(archiving, true)} busy={updateTag.isPending} title={`Archive “${archiving?.name}”?`} confirmLabel="Archive">
        The {number(archiving?.contacts)} contacts who have it keep it, and segments using it still work. It can’t be added to anyone new until you restore it.
      </ConfirmDialog>
    </Card>
  )
}
