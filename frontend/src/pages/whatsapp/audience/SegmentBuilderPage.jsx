import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import {
  useAudienceConfig,
  useAudienceSegment,
  useCreateSegment,
  useSegmentAction,
  useSegmentMembers,
  useSegmentPreview,
  useUpdateSegment,
} from '../../../api/audience'
import { useAuth } from '../../../auth/useAuth'
import { AlertIcon, ChevronLeftIcon, CopyPlusIcon, RefreshIcon } from '../../../components/icons'
import { PageHeader } from '../../../components/PageHeader'
import { useToast } from '../../../components/toast/useToast'
import { Alert } from '../../../components/ui/Alert'
import { Button } from '../../../components/ui/Button'
import { buttonStyles } from '../../../components/ui/button-styles'
import { Card, CardHeader } from '../../../components/ui/Card'
import { Checkbox } from '../../../components/ui/Checkbox'
import { ConfirmDialog } from '../../../components/ui/ConfirmDialog'
import { EmptyState } from '../../../components/ui/EmptyState'
import { FormField } from '../../../components/ui/FormField'
import { Input } from '../../../components/ui/Input'
import { Pagination } from '../../../components/ui/Pagination'
import { Pill } from '../../../components/ui/Pill'
import { Select } from '../../../components/ui/Select'
import { Skeleton } from '../../../components/ui/Skeleton'
import { Spinner } from '../../../components/ui/Spinner'
import { Textarea } from '../../../components/ui/Textarea'
import { P } from '../../../constants/permissions'
import { useDebouncedValue } from '../../../hooks/useDebouncedValue'
import { cn } from '../../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../../lib/format'
import { ConditionBuilder } from './ConditionBuilder'
import { ContactDrawer } from './ContactDrawer'
import { ConsentPill, EligibilityPill } from './audienceBits'
import { TYPE_INFO, cellClass, headClass, labelsFrom, number } from './audienceFormat'
import { countIncomplete, countRules, emptyTree, errorsById, toApi, withIds } from './conditionTree'

const PREVIEW_SIZE = 10

/** The live count: contacts, eligible, and why the rest are left out. */
function CountCard({ preview, pending, error, type, savedCounts }) {
  const counts = preview?.counts
  return (
    <Card className="gap-3" aria-live="polite">
      <CardHeader
        title={type === 'static' ? 'Members' : 'Live count'}
        subtitle={type === 'static' ? 'Contacts in this list now' : 'Updates as you change the conditions'}
        action={pending && <Spinner size={18} className="text-accent-ink" />}
      />
      {error ? (
        <Alert>{error.message}</Alert>
      ) : !counts ? (
        <Skeleton className="h-20 rounded-xl" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col rounded-xl bg-page px-4 py-3">
              <span className="text-[0.78125rem] font-semibold text-muted">Contacts</span>
              <span className="text-[1.75rem] leading-tight font-bold tabular-nums">{number(counts.contacts)}</span>
            </div>
            <div className="flex flex-col rounded-xl bg-mint px-4 py-3 text-mint-ink">
              <span className="text-[0.78125rem] font-semibold">Eligible to message</span>
              <span className="text-[1.75rem] leading-tight font-bold tabular-nums">{number(counts.eligible)}</span>
            </div>
          </div>
          <p className="text-[0.78125rem] text-muted">
            Eligible: a mobile number, opted in, not opted out and not on the do-not-contact list. Campaigns check this again just before sending.
          </p>
          {savedCounts?.calculatedAt && (
            <p className="text-[0.75rem] text-muted">Saved count {number(savedCounts.contacts)} · counted {formatRelativeTime(savedCounts.calculatedAt)}</p>
          )}
        </>
      )}
    </Card>
  )
}

function PreviewTable({ preview, labels, page, onPage, onOpen, selectable, selected, onToggle }) {
  const contacts = preview?.contacts ?? []
  return (
    <>
      <div className="overflow-auto scrollbar-thin">
        <table aria-label="Matching contacts" className="w-full min-w-[44rem] border-separate border-spacing-0 text-left text-[0.84375rem]">
          <thead>
            <tr>
              {selectable && <th scope="col" className={cn(headClass, 'w-10 pl-5')}><span className="sr-only">Select</span></th>}
              <th scope="col" className={cn(headClass, !selectable && 'pl-5')}>Contact</th>
              <th scope="col" className={headClass}>City</th>
              <th scope="col" className={headClass}>Lead</th>
              <th scope="col" className={headClass}>Last interaction</th>
              <th scope="col" className={cn(headClass, 'pr-5')}>Consent</th>
            </tr>
          </thead>
          <tbody>
            {!preview
              ? Array.from({ length: 5 }, (_, index) => (
                  <tr key={index}>
                    <td colSpan={selectable ? 6 : 5} className={cn(cellClass, 'px-5')}><Skeleton className="h-4 rounded-md" /></td>
                  </tr>
                ))
              : contacts.map((contact) => (
                  <tr key={contact.id} className="group hover:bg-page">
                    {selectable && (
                      <td className={cn(cellClass, 'pl-5')}>
                        <Checkbox aria-label={`Select ${contact.name}`} checked={selected.has(contact.id)} onChange={() => onToggle(contact.id)} />
                      </td>
                    )}
                    <td className={cn(cellClass, !selectable && 'pl-5')}>
                      <button type="button" onClick={() => onOpen(contact.id)} className="block cursor-pointer text-left font-semibold group-hover:text-accent-ink">{contact.name}</button>
                      <span className="text-[0.78125rem] text-muted tabular-nums">{contact.phone}</span>
                    </td>
                    <td className={cn(cellClass, 'text-ink-2')}>{contact.city || '—'}</td>
                    <td className={cn(cellClass, 'text-ink-2')}>{contact.leadStatus ? labels.status(contact.leadStatus) : '—'}</td>
                    <td className={cn(cellClass, 'text-ink-2')}>{contact.lastInteractionAt ? formatRelativeTime(contact.lastInteractionAt) : '—'}</td>
                    <td className={cn(cellClass, 'pr-5')}>
                      <span className="flex flex-wrap gap-1">
                        <ConsentPill status={contact.consent.status} />
                        {!contact.eligible && contact.consent.status === 'opted_in' && <EligibilityPill contact={contact} />}
                      </span>
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {preview && preview.pagination.total > PREVIEW_SIZE && (
        <div className="px-5">
          <Pagination page={page} limit={PREVIEW_SIZE} total={preview.pagination.total} totalPages={preview.pagination.totalPages} onPageChange={onPage} itemLabel="contacts" />
        </div>
      )}
      {preview && contacts.length === 0 && <p className="px-5 py-6 text-center text-[0.84375rem] text-muted">No contact matches yet.</p>}
    </>
  )
}

/**
 * New segment (/whatsapp/audience/segments/new?brand=) or an existing one (/segments/:id).
 * Dynamic: the condition builder with a live count. Static: its members, plus "add everyone
 * matching" with the same builder.
 */
export function SegmentBuilderPage() {
  const { id } = useParams()
  // A fresh builder per segment (e.g. after "Duplicate" opens the copy).
  return <SegmentBuilder key={id ?? 'new'} id={id} />
}

function SegmentBuilder({ id }) {
  const isNew = !id
  const [search] = useSearchParams()
  const navigate = useNavigate()
  const toast = useToast()
  const { can } = useAuth()
  const segmentQuery = useAudienceSegment(id)
  const segment = segmentQuery.data
  const [form, setForm] = useState(() => ({ name: '', description: '', brand: search.get('brand') ?? '', type: 'dynamic' }))
  const [tree, setTree] = useState(emptyTree)
  const [loadedId, setLoadedId] = useState(null)
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [confirm, setConfirm] = useState(null)
  const [saveErrors, setSaveErrors] = useState(null)
  const brand = form.brand
  const config = useAudienceConfig(brand || undefined)
  const labels = labelsFrom(config.data)
  const create = useCreateSegment()
  const save = useUpdateSegment()
  const action = useSegmentAction()
  const members = useSegmentMembers()

  // Fill the form once the saved segment arrives (and again after "Reset").
  if (segment && loadedId !== segment.id) {
    setForm({ name: segment.name, description: segment.description, brand: segment.brand, type: segment.type })
    setTree(withIds(segment.conditions))
    setLoadedId(segment.id)
  }

  const type = form.type
  const archived = segment?.status === 'archived'
  const canEdit = isNew ? can(P.AUDIENCE_SEGMENT_CREATE) : can(P.AUDIENCE_SEGMENT_EDIT) && !archived
  const conditions = useMemo(() => toApi(tree, { completeOnly: true }), [tree])
  const rules = countRules(tree)
  const incomplete = countIncomplete(tree)

  // Dynamic: the conditions' matches. Static (saved): its members.
  const body = useMemo(() => {
    if (!brand || (type === 'static' && isNew)) return null
    if (type === 'static') return { brand, type: 'static', segmentId: id, page, limit: PREVIEW_SIZE }
    return { brand, type: 'dynamic', conditions, page, limit: PREVIEW_SIZE }
  }, [brand, type, isNew, id, conditions, page])
  const debounced = useDebouncedValue(body, 400)
  const preview = useSegmentPreview(debounced, { enabled: Boolean(debounced) && (isNew || loadedId === id) })
  // Static segment: "add everyone matching" (counted separately from the members list).
  const addBody = useMemo(() => (type === 'static' && !isNew && rules > 0 ? { brand, type: 'dynamic', conditions, page: 1, limit: 1 } : null), [type, isNew, rules, brand, conditions])
  const addDebounced = useDebouncedValue(addBody, 400)
  const addPreview = useSegmentPreview(addDebounced, { enabled: Boolean(addDebounced) })

  const previewErrors = preview.error?.code === 'SEGMENT_CONDITIONS_INVALID' ? preview.error.details : null
  const errors = useMemo(
    () => (saveErrors ? errorsById(tree, saveErrors) : previewErrors ? errorsById(tree, previewErrors, { completeOnly: true }) : {}),
    [tree, saveErrors, previewErrors],
  )

  // Changes reset the preview page and stale save errors.
  const changeTree = (next) => {
    setTree(next)
    setPage(1)
    setSaveErrors(null)
  }
  const changeForm = (changes) => setForm((current) => ({ ...current, ...changes }))

  const dirty = isNew
    ? Boolean(form.name.trim() || rules)
    : segment && (form.name !== segment.name || form.description !== segment.description || JSON.stringify(toApi(tree)) !== JSON.stringify(toApi(withIds(segment.conditions))))

  async function submit() {
    setSaveErrors(null)
    const payload = { name: form.name.trim(), description: form.description.trim() }
    try {
      if (isNew) {
        const created = await create.mutateAsync({
          ...payload,
          brand,
          type,
          ...(type === 'dynamic' ? { conditions: toApi(tree) } : {}),
        })
        toast.success('Segment saved', created.name)
        navigate(`/whatsapp/audience/segments/${created.id}`, { replace: true })
      } else {
        const saved = await save.mutateAsync({ id, ...payload, ...(type === 'dynamic' ? { conditions: toApi(tree) } : {}) })
        // Show what the server kept (values come back normalised, e.g. lower-case text).
        setForm({ name: saved.name, description: saved.description, brand: saved.brand, type: saved.type })
        setTree(withIds(saved.conditions))
        toast.success('Segment saved')
      }
    } catch (error) {
      if (error.code === 'SEGMENT_CONDITIONS_INVALID') setSaveErrors(error.details)
      toast.error('Couldn’t save', error.message)
    }
  }

  async function runAction(name) {
    try {
      const result = await action.mutateAsync({ id, action: name })
      setConfirm(null)
      if (name === 'duplicate') {
        toast.success('Segment duplicated', result.name)
        navigate(`/whatsapp/audience/segments/${result.id}`)
      } else if (name === 'recalculate') toast.success('Counted again', `${number(result.counts.contacts)} contacts, ${number(result.counts.eligible)} eligible`)
      else toast.success(name === 'archive' ? 'Segment archived' : 'Segment restored')
    } catch (error) {
      toast.error('Couldn’t do that', error.message)
    }
  }

  async function changeMembers(request, label) {
    try {
      const result = await members.mutateAsync({ id, ...request })
      toast.success(label, `${number(result.changed)} changed · ${number(result.counts.contacts)} members now`)
      setSelected(new Set())
      setConfirm(null)
      if (request.conditions) changeTree(emptyTree())
    } catch (error) {
      toast.error('Couldn’t change the members', error.message)
    }
  }

  if (!isNew && segmentQuery.isError) {
    return <EmptyState icon={AlertIcon} tone="rose" title="Can’t open this segment" description={segmentQuery.error.message} action={<Link to="/whatsapp/audience?tab=segments" className={buttonStyles({ variant: 'secondary' })}>Back to segments</Link>} />
  }
  if (!isNew && !segment) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-12 w-72 rounded-xl" />
        <Skeleton className="h-64 rounded-section" />
      </div>
    )
  }

  const busy = create.isPending || save.isPending
  const missingBrand = isNew && !brand
  const canSave = canEdit && form.name.trim() && brand && incomplete === 0 && (type === 'static' || rules > 0) && dirty
  const backTo = `/whatsapp/audience?tab=segments${brand ? `&brand=${brand}` : ''}`

  return (
    <div className="flex flex-col gap-5">
      <Link to={backTo} className={buttonStyles({ variant: 'ghost', size: 'sm', className: 'w-fit' })}>
        <ChevronLeftIcon size={16} /> Segments
      </Link>
      <PageHeader
        title={isNew ? 'New segment' : segment.name}
        eyebrow={
          isNew
            ? 'WhatsApp audience · build a group of contacts for campaigns'
            : `${labels.brand(segment.brand)} · ${TYPE_INFO[segment.type].label} · created ${formatDateTime(segment.createdAt)}${segment.createdBy ? ` by ${segment.createdBy.name}` : ''}`
        }
        actions={
          !isNew && (
            <>
              <Button variant="secondary" onClick={() => runAction('recalculate')} loading={action.isPending && action.variables?.action === 'recalculate'} disabled={archived}>
                <RefreshIcon size={17} /> Count again
              </Button>
              {can(P.AUDIENCE_SEGMENT_CREATE) && (
                <Button variant="secondary" onClick={() => runAction('duplicate')} loading={action.isPending && action.variables?.action === 'duplicate'}>
                  <CopyPlusIcon size={17} /> Duplicate
                </Button>
              )}
              {can(P.AUDIENCE_SEGMENT_ARCHIVE) &&
                (archived ? (
                  <Button variant="secondary" onClick={() => runAction('restore')}>Restore</Button>
                ) : (
                  <Button variant="danger" onClick={() => setConfirm('archive')}>Archive</Button>
                ))}
            </>
          )
        }
      />

      {archived && <Alert tone="warning">This segment is archived: it is not offered to campaigns. Restore it to use or change it.</Alert>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card className="gap-4">
            <CardHeader title="Details" />
            <div className="grid gap-4 md:grid-cols-2">
              <FormField id="segment-name" label="Name">
                <Input id="segment-name" value={form.name} maxLength={80} disabled={!canEdit} onChange={(event) => changeForm({ name: event.target.value })} placeholder="For example: Delhi mattress enquiries, last 90 days" data-autofocus />
              </FormField>
              <div className="grid grid-cols-2 gap-4">
                <FormField id="segment-brand" label="Brand" hint={isNew ? undefined : 'A segment stays with its brand'}>
                  <Select id="segment-brand" value={brand} disabled={!isNew} onChange={(event) => { changeForm({ brand: event.target.value }); changeTree(emptyTree()) }}>
                    <option value="">Pick a brand</option>
                    {(config.data?.brands ?? []).map((item) => (
                      <option key={item.key} value={item.key}>{item.label}</option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="segment-type" label="Type" hint={TYPE_INFO[type].hint}>
                  <Select id="segment-type" value={type} disabled={!isNew} onChange={(event) => { changeForm({ type: event.target.value }); changeTree(emptyTree()) }}>
                    <option value="dynamic">Dynamic</option>
                    <option value="static">Static</option>
                  </Select>
                </FormField>
              </div>
            </div>
            <FormField id="segment-description" label="Description (optional)">
              <Textarea id="segment-description" rows={2} maxLength={500} value={form.description} disabled={!canEdit} onChange={(event) => changeForm({ description: event.target.value })} />
            </FormField>
          </Card>

          {missingBrand ? (
            <Card><p className="py-4 text-center text-[0.875rem] text-muted">Pick a brand first: segments, tags and consent belong to one brand.</p></Card>
          ) : type === 'static' && isNew ? (
            <Card className="gap-2">
              <CardHeader title="Members" />
              <p className="text-[0.84375rem] text-ink-2">
                Save the segment, then add contacts: pick them on <strong>All contacts</strong> (or everyone matching a filter), or add everyone matching conditions here after saving.
              </p>
            </Card>
          ) : (
            <Card className="gap-4">
              <CardHeader
                title={type === 'static' ? 'Add contacts matching…' : 'Conditions'}
                subtitle={type === 'static' ? 'Adds the contacts who match now; later matches are not added on their own' : `${rules} condition${rules === 1 ? '' : 's'}${incomplete ? ` · ${incomplete} unfinished` : ''}`}
                action={
                  canEdit && (
                    <span className="flex gap-1.5">
                      <Button size="sm" variant="ghost" disabled={rules === 0} onClick={() => changeTree(emptyTree())}>Clear conditions</Button>
                      {!isNew && type === 'dynamic' && (
                        <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setLoadedId(null)}>Reset</Button>
                      )}
                    </span>
                  )
                }
              />
              <ConditionBuilder tree={tree} onChange={changeTree} config={config.data} brand={brand} refLabels={segment?.labels} errors={errors} disabled={!canEdit} />
              {type === 'static' && canEdit && rules > 0 && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    disabled={incomplete > 0 || !addPreview.data || addPreview.data.counts.contacts === 0}
                    loading={members.isPending}
                    onClick={() => changeMembers({ action: 'add', conditions: toApi(tree) }, 'Contacts added')}
                  >
                    Add {addPreview.data ? number(addPreview.data.counts.contacts) : '…'} matching contacts
                  </Button>
                  {addPreview.isFetching && <Spinner size={18} className="text-accent-ink" />}
                </div>
              )}
            </Card>
          )}

          {!missingBrand && !(type === 'static' && isNew) && (
            <Card className="gap-3 px-0 pb-3">
              <CardHeader
                className="px-6.5"
                title={type === 'static' ? 'Members' : 'Preview'}
                subtitle={type === 'static' ? 'Contacts in this list' : 'Contacts matching the conditions now'}
                action={
                  type === 'static' &&
                  canEdit &&
                  selected.size > 0 && (
                    <Button size="sm" variant="danger" onClick={() => setConfirm('remove')}>Remove {number(selected.size)}</Button>
                  )
                }
              />
              {preview.isError && !previewErrors ? (
                <div className="px-6.5"><Alert>{preview.error.message}</Alert></div>
              ) : (
                <PreviewTable
                  preview={preview.data}
                  labels={labels}
                  page={page}
                  onPage={setPage}
                  onOpen={setOpenId}
                  selectable={type === 'static' && canEdit}
                  selected={selected}
                  onToggle={(contactId) => {
                    const next = new Set(selected)
                    if (next.has(contactId)) next.delete(contactId)
                    else next.add(contactId)
                    setSelected(next)
                  }}
                />
              )}
            </Card>
          )}
        </div>

        <div className="flex flex-col gap-5 xl:sticky xl:top-4 xl:self-start">
          {body && <CountCard preview={preview.data} pending={preview.isFetching} error={preview.isError && !previewErrors ? preview.error : null} type={type} savedCounts={segment ? { ...segment.counts, calculatedAt: segment.calculatedAt } : null} />}
          {canEdit && (
            <Card className="gap-3">
              {incomplete > 0 && <p className="text-[0.8125rem] text-muted">Finish or remove {incomplete} unfinished condition{incomplete === 1 ? '' : 's'} to save.</p>}
              {type === 'dynamic' && rules === 0 && brand && <p className="text-[0.8125rem] text-muted">Add at least one condition.</p>}
              <Button onClick={submit} loading={busy} disabled={!canSave}>
                {isNew ? 'Save segment' : 'Save changes'}
              </Button>
              {!isNew && segment.updatedAt && (
                <p className="text-[0.75rem] text-muted">
                  Last changed {formatRelativeTime(segment.updatedAt)}
                  {segment.updatedBy ? ` by ${segment.updatedBy.name}` : ''}
                </p>
              )}
            </Card>
          )}
          {!isNew && (
            <Card className="gap-2 text-[0.8125rem]">
              <CardHeader title="For campaigns" />
              <p className="text-ink-2">
                Campaigns pick this segment by name. When a campaign is prepared, everyone eligible is copied into a fixed recipient list and checked again before each message.
              </p>
              <Pill size="sm" tone={TYPE_INFO[segment.type].tone} className="w-fit">{TYPE_INFO[segment.type].label}</Pill>
            </Card>
          )}
        </div>
      </div>

      <ContactDrawer contactId={openId} onClose={() => setOpenId(null)} config={config.data} tags={config.data?.tags ?? []} />
      <ConfirmDialog open={confirm === 'archive'} onClose={() => setConfirm(null)} onConfirm={() => runAction('archive')} busy={action.isPending} title="Archive this segment?" confirmLabel="Archive" tone="danger">
        It leaves the campaign list and stops being counted. Campaigns already prepared keep their recipients. You can restore it later.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === 'remove'}
        onClose={() => setConfirm(null)}
        onConfirm={() => changeMembers({ action: 'remove', contactIds: [...selected] }, 'Removed from the segment')}
        busy={members.isPending}
        title={`Remove ${number(selected.size)} contact${selected.size === 1 ? '' : 's'}?`}
        confirmLabel="Remove"
        tone="danger"
      >
        They stay in All contacts; only this list changes.
      </ConfirmDialog>
    </div>
  )
}
