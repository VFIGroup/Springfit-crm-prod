/**
 * Standard header for every signed-in page. Also sets the browser tab title.
 *
 *   <PageHeader title="Leads" eyebrow="12 new today" actions={<Button>Add lead</Button>} />
 *
 * @param {string}    title    Page name (also used for the tab title)
 * @param {ReactNode} eyebrow  Small line above the title
 * @param {ReactNode} badge    Shown next to the title, e.g. a <Pill>
 * @param {ReactNode} actions  Buttons/search on the right; they wrap under the title on small screens
 */
export function PageHeader({ title, eyebrow, badge, actions }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <title>{`VFI CRM · ${title}`}</title>
      <div className="flex flex-col gap-1.5">
        {eyebrow && <span className="text-[0.84375rem] text-muted">{eyebrow}</span>}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
          {badge}
        </div>
      </div>
      {actions && (
        <div className="flex grow basis-90 flex-wrap items-center justify-end gap-2.5">{actions}</div>
      )}
    </header>
  )
}
