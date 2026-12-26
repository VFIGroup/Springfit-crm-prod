import { useState } from 'react'
import { CloseIcon, PlusIcon, TrashIcon } from '../../../components/icons'
import { Button } from '../../../components/ui/Button'
import { Input } from '../../../components/ui/Input'
import { SearchSelect } from '../../../components/ui/SearchSelect'
import { Select } from '../../../components/ui/Select'
import { cn } from '../../../lib/cn'
import { focusRing } from '../../../lib/styles'
import { OPERATOR_KINDS, countRules, defaultValue, isComplete, newGroup, newRule, updateNode } from './conditionTree'

const control = 'h-10 text-[0.84375rem]'

/** Choices for a choice field: fixed options, or people / teams / tags from /config. */
function choicesFor(field, { config, brand, refLabels }) {
  if (!field) return []
  if (field.ref === 'user') return (config?.people ?? []).map((person) => ({ value: person.id, label: person.name, hint: person.active ? undefined : 'Left' }))
  if (field.ref === 'team') return (config?.teams ?? []).filter((team) => !team.brand || team.brand === brand).map((team) => ({ value: team.id, label: team.name }))
  if (field.ref === 'tag') {
    const tags = (config?.tags ?? []).filter((tag) => tag.brand === brand).map((tag) => ({ value: tag.id, label: tag.name, hint: tag.archived ? 'Archived' : undefined }))
    // A saved segment may name a tag the list no longer has.
    for (const [id, tag] of Object.entries(refLabels?.tag ?? {})) if (!tags.some((item) => item.value === id)) tags.push({ value: id, label: tag.name })
    return tags
  }
  return (field.options ?? []).map((option) => ({ value: option.value, label: option.label }))
}

function Chip({ label, onRemove, disabled, text }) {
  return (
    // Typed text is stored lower-case by the server; shown with capitals ("delhi" -> "Delhi").
    <span className={cn('inline-flex h-7 items-center gap-1 rounded-full bg-lavender pr-1 pl-2.5 text-[0.78125rem] font-semibold text-lavender-ink', text && 'capitalize')}>
      {label}
      {!disabled && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} className={cn('flex size-5 cursor-pointer items-center justify-center rounded-full hover:bg-surface/60', focusRing)}>
          <CloseIcon size={12} />
        </button>
      )}
    </span>
  )
}

/** Several values: chips, plus a picker (choices) or a box where Enter adds the text. */
function ListValue({ field, value, onChange, choices, disabled, label }) {
  const [draft, setDraft] = useState('')
  const values = Array.isArray(value) ? value : []
  const labelOf = (item) => choices.find((choice) => choice.value === item)?.label ?? String(item)
  const add = (item) => {
    const text = String(item).trim()
    if (text && !values.includes(text)) onChange([...values, text])
    setDraft('')
  }
  return (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {values.map((item) => (
        <Chip key={item} label={labelOf(item)} text={field.type !== 'choice'} disabled={disabled} onRemove={() => onChange(values.filter((other) => other !== item))} />
      ))}
      {!disabled &&
        (field.type === 'choice' ? (
          <SearchSelect
            variant="filter"
            label={`${label}: add a value`}
            value=""
            placeholder={values.length ? 'Add another' : 'Pick values'}
            options={choices.filter((choice) => !values.includes(choice.value))}
            onChange={(next) => next && add(next)}
            className={cn(control, 'h-9')}
            wrapperClassName="w-44"
          />
        ) : (
          <Input
            aria-label={`${label}: type a value and press Enter`}
            placeholder={values.length ? 'Add another' : 'Type, then Enter'}
            value={draft}
            maxLength={100}
            onChange={(event) => {
              const text = event.target.value
              if (text.includes(',')) text.split(',').forEach(add)
              else setDraft(text)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                add(draft)
              }
            }}
            onBlur={() => draft && add(draft)}
            className="h-9 w-44 px-3 text-[0.84375rem]"
          />
        ))}
    </div>
  )
}

/** One value of the right kind for the field. */
function SingleValue({ field, operator, value, onChange, choices, disabled, label }) {
  if (field.type === 'boolean') {
    return (
      <Select variant="filter" aria-label={label} value={value === false ? 'no' : 'yes'} onChange={(event) => onChange(event.target.value === 'yes')} disabled={disabled} className={control} wrapperClassName="w-28">
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    )
  }
  if (field.type === 'choice') {
    return (
      <SearchSelect variant="filter" label={label} value={value ?? ''} placeholder="Pick one" options={choices} onChange={onChange} disabled={disabled} className={control} wrapperClassName="w-52" />
    )
  }
  const days = operator === 'in_last_days' || operator === 'not_in_last_days'
  if (field.type === 'date' && !days) {
    return <Input type="date" aria-label={label} value={value ?? ''} onChange={(event) => onChange(event.target.value)} disabled={disabled} className="h-10 w-44 px-3 text-[0.84375rem]" />
  }
  if (field.type === 'number' || field.type === 'days' || days) {
    return (
      <span className="flex items-center gap-2">
        <Input
          type="number"
          inputMode="numeric"
          min={days ? 1 : 0}
          step={field.type === 'number' && !days ? 'any' : 1}
          aria-label={label}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value === '' ? '' : Number(event.target.value))}
          disabled={disabled}
          className="h-10 w-28 px-3 text-[0.84375rem]"
        />
        {(days || field.type === 'days') && <span className="text-[0.8125rem] text-muted">days</span>}
        {field.key === 'totalSpent' && <span className="text-[0.8125rem] text-muted">₹</span>}
      </span>
    )
  }
  return <Input aria-label={label} value={value ?? ''} maxLength={100} onChange={(event) => onChange(event.target.value)} disabled={disabled} placeholder="Type a value" className="h-10 w-52 px-3 text-[0.84375rem]" />
}

function RangeValue({ field, operator, value, onChange, disabled, label }) {
  const [from, to] = Array.isArray(value) ? value : ['', '']
  return (
    <span className="flex flex-wrap items-center gap-2">
      <SingleValue field={field} operator={operator} value={from} onChange={(next) => onChange([next, to])} disabled={disabled} label={`${label} from`} choices={[]} />
      <span className="text-[0.8125rem] text-muted">and</span>
      <SingleValue field={field} operator={operator} value={to} onChange={(next) => onChange([from, next])} disabled={disabled} label={`${label} to`} choices={[]} />
    </span>
  )
}

function RuleRow({ rule, context, onChange, onRemove, errors }) {
  const { fields, operators, disabled } = context
  const field = fields.find((item) => item.key === rule.field)
  const kind = OPERATOR_KINDS[rule.operator]
  const choices = choicesFor(field, context)
  const label = field?.label ?? 'Condition'
  const groups = [...new Set(fields.map((item) => item.group))]
  const incomplete = !isComplete(rule)

  const setField = (key) => {
    const next = fields.find((item) => item.key === key)
    onChange({ ...rule, field: key, operator: next?.ops[0] ?? '', value: defaultValue(next, next?.ops[0], operators) })
  }
  const setOperator = (operator) => {
    const sameKind = OPERATOR_KINDS[operator] === kind
    const daysChange = ['in_last_days', 'not_in_last_days'].includes(operator) !== ['in_last_days', 'not_in_last_days'].includes(rule.operator)
    onChange({ ...rule, operator, value: sameKind && !daysChange ? rule.value : defaultValue(field, operator, operators) })
  }

  return (
    <div className={cn('flex flex-col gap-1.5 rounded-xl border bg-surface px-3 py-2.5', errors ? 'border-rose-ink' : 'border-line')}>
      <div className="flex flex-wrap items-center gap-2">
        <Select variant="filter" aria-label="Field" value={rule.field} onChange={(event) => setField(event.target.value)} disabled={disabled} className={control} wrapperClassName="w-52">
          <option value="" disabled>Pick a field</option>
          {groups.map((group) => (
            <optgroup key={group} label={group}>
              {fields.filter((item) => item.group === group).map((item) => (
                <option key={item.key} value={item.key}>{item.label}</option>
              ))}
            </optgroup>
          ))}
        </Select>
        {field && (
          <Select variant="filter" aria-label={`${label}: operator`} value={rule.operator} onChange={(event) => setOperator(event.target.value)} disabled={disabled} className={control} wrapperClassName="w-48">
            {field.ops.map((op) => (
              <option key={op} value={op}>{operators?.[op]?.label ?? op}</option>
            ))}
          </Select>
        )}
        {field && kind === 'list' && <ListValue field={field} value={rule.value} onChange={(value) => onChange({ ...rule, value })} choices={choices} disabled={disabled} label={label} />}
        {field && kind === 'range' && <RangeValue field={field} operator={rule.operator} value={rule.value} onChange={(value) => onChange({ ...rule, value })} disabled={disabled} label={label} />}
        {field && kind === 'single' && <SingleValue field={field} operator={rule.operator} value={rule.value} onChange={(value) => onChange({ ...rule, value })} choices={choices} disabled={disabled} label={label} />}
        {!disabled && (
          <button type="button" onClick={onRemove} aria-label={`Remove the ${label} condition`} className={cn('ml-auto flex size-9 flex-none cursor-pointer items-center justify-center rounded-xl text-muted hover:bg-rose hover:text-rose-ink', focusRing)}>
            <TrashIcon size={16} />
          </button>
        )}
      </div>
      {field?.hint && <span className="text-[0.75rem] text-muted">{field.hint}</span>}
      {errors?.map((message) => (
        <span key={message} role="alert" className="text-[0.78125rem] font-semibold text-rose-ink">{message}</span>
      ))}
      {!errors && incomplete && field && !disabled && <span className="text-[0.75rem] text-muted">Finish this condition: it is left out of the count until then.</span>}
    </div>
  )
}

function GroupBox({ group, depth, context, onChange, onRemove, errors }) {
  const { maxDepth, disabled, canAddRule } = context
  const update = (id, change) => onChange(updateNode(group, id, change))
  const joiner = group.op === 'and' ? 'AND' : 'OR'
  return (
    <div className={cn('flex flex-col gap-2.5 rounded-section border p-3.5', depth === 1 ? 'border-line bg-page/60' : 'border-dashed border-line bg-surface/70')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[0.8125rem] font-semibold text-ink-2">{depth === 1 ? 'Contacts who match' : 'Match'}</span>
        <div role="radiogroup" aria-label="Join conditions with" className="flex rounded-control border border-line bg-surface p-0.5">
          {[
            ['and', 'all (AND)'],
            ['or', 'any (OR)'],
          ].map(([op, text]) => (
            <button
              key={op}
              type="button"
              role="radio"
              aria-checked={group.op === op}
              disabled={disabled}
              onClick={() => onChange({ ...group, op })}
              className={cn('h-8 cursor-pointer rounded-[9px] px-3 text-[0.78125rem] font-semibold disabled:cursor-default', focusRing, group.op === op ? 'bg-accent text-white' : 'text-ink-3 hover:text-ink')}
            >
              {text}
            </button>
          ))}
        </div>
        <span className="text-[0.8125rem] text-muted">of these conditions</span>
        {onRemove && !disabled && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onRemove}>
            <TrashIcon size={15} /> Remove group
          </Button>
        )}
      </div>
      {errors[group.id]?.map((message) => (
        <span key={message} role="alert" className="text-[0.78125rem] font-semibold text-rose-ink">{message}</span>
      ))}

      {group.children.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-[0.84375rem] text-muted">
          {depth === 1 ? 'No conditions yet: this matches every contact of the brand. Add a condition to narrow it.' : 'An empty group. Add a condition or remove it.'}
        </p>
      ) : (
        <ol className="flex flex-col gap-2">
          {group.children.map((child, index) => (
            <li key={child.id} className="flex flex-col gap-2">
              {index > 0 && (
                <span aria-hidden="true" className="ml-3 w-fit rounded-md bg-lavender px-2 py-0.5 text-[0.6875rem] font-bold tracking-[0.08em] text-lavender-ink">
                  {joiner}
                </span>
              )}
              {child.type === 'group' ? (
                <GroupBox group={child} depth={depth + 1} context={context} errors={errors} onChange={(next) => update(child.id, () => next)} onRemove={() => update(child.id, () => null)} />
              ) : (
                <RuleRow rule={child} context={context} errors={errors[child.id]} onChange={(next) => update(child.id, () => next)} onRemove={() => update(child.id, () => null)} />
              )}
            </li>
          ))}
        </ol>
      )}

      {!disabled && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!canAddRule} onClick={() => onChange({ ...group, children: [...group.children, newRule()] })}>
            <PlusIcon size={15} /> Condition
          </Button>
          {depth < maxDepth && (
            <Button size="sm" variant="ghost" disabled={!canAddRule} onClick={() => onChange({ ...group, children: [...group.children, newGroup(group.op === 'and' ? 'or' : 'and', [newRule()])] })}>
              <PlusIcon size={15} /> Group
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The visual AND/OR builder: groups of conditions, nested up to the API's depth limit.
 * `errors` maps node ids to messages (from the API's SEGMENT_CONDITIONS_INVALID details).
 */
export function ConditionBuilder({ tree, onChange, config, brand, refLabels, errors = {}, disabled = false }) {
  const maxRules = config?.limits?.maxRules ?? 25
  const rules = countRules(tree)
  const context = {
    fields: config?.fields ?? [],
    operators: config?.operators,
    config,
    brand,
    refLabels,
    disabled,
    maxDepth: config?.limits?.maxDepth ?? 3,
    canAddRule: rules < maxRules,
  }
  return (
    <div className="flex flex-col gap-2">
      <GroupBox group={tree} depth={1} context={context} errors={errors} onChange={onChange} />
      {!disabled && rules >= maxRules && <span className="text-[0.78125rem] text-muted">That is the most conditions one segment can have ({maxRules}).</span>}
    </div>
  )
}
