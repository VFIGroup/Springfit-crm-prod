import { Fragment } from 'react'

/** Orbi's text: short paragraphs, "- " lists and **bold**. Nothing else is interpreted (no HTML). */
export function OrbiText({ text }) {
  const bold = (line) =>
    line.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
      part.startsWith('**') && part.endsWith('**') ? (
        <strong key={index} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      ) : (
        <Fragment key={index}>{part}</Fragment>
      ),
    )
  const groups = []
  for (const line of text.split('\n')) {
    const item = /^\s*[-•*]\s+(.*)$/.exec(line)
    if (item) {
      const last = groups.at(-1)
      if (last?.list) last.items.push(item[1])
      else groups.push({ list: true, items: [item[1]] })
    } else if (line.trim()) {
      groups.push({ list: false, text: line })
    }
  }
  return (
    <div className="flex flex-col gap-1.5">
      {groups.map((group, index) =>
        group.list ? (
          <ul key={index} className="ml-4 list-disc space-y-0.5 marker:text-muted">
            {group.items.map((item, itemIndex) => (
              <li key={itemIndex}>{bold(item)}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>{bold(group.text)}</p>
        ),
      )}
    </div>
  )
}
