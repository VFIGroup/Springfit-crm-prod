import { useState } from 'react'
import { cn } from '../../lib/cn'
import { focusRing } from '../../lib/styles'

const CATEGORIES = [
  {
    key: 'smileys',
    label: 'Smileys',
    icon: '😀',
    emojis: '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 🤔 🤨 😐 😑 🙄 😏 😬 😮 😲 😳 🥺 😢 😭 😤 😠 😡 🤯 😱 😴 🤒 🥳 😎 🤓 😌 🙃'.split(' '),
  },
  {
    key: 'people',
    label: 'People',
    icon: '👍',
    emojis: '👍 👎 👌 ✌️ 🤞 🤟 🤘 👏 🙌 👐 🤝 🙏 💪 👋 🤚 ✋ 👀 ☝️ 👇 👉 👈 🤷 🤦 🙋 💁 🙆 🙅 🧑‍💻 🧑‍🔧 🧑‍💼'.split(' '),
  },
  {
    key: 'symbols',
    label: 'Hearts and symbols',
    icon: '❤️',
    emojis: '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✅ ❌ ⭐ 🌟 ✨ 🔥 🎉 🎊 🏆 💡 ⚡ ❗ ❓ ⏰ 📌 📎 ➕ ➖ ✔️ ⚠️ 🚫 🆗 🔴 🟢 🟡'.split(' '),
  },
  {
    key: 'work',
    label: 'Work',
    icon: '💼',
    emojis: '📞 📱 💻 📧 📅 📍 🚗 🏠 🏢 📦 🛏️ 🛒 💰 💳 📈 📉 📝 📋 🔔 🔑 🔒 🧾 📊 🛠️ 🔧 🏪 🚚 🧰'.split(' '),
  },
  {
    key: 'life',
    label: 'Food and fun',
    icon: '☕',
    emojis: '☕ 🍵 🍕 🍔 🍰 🍪 🥤 🎂 🍫 🌞 🌧️ ☔ 🌈 🎵 ⚽ 🏏 🎮 🎬 ✈️ 🌴 🪔 🎁'.split(' '),
  },
]

const RECENT_KEY = 'vfi-chat-recent-emoji'

function readRecent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]').slice(0, 16)
  } catch {
    return []
  }
}

/** Remembers an emoji so it shows first next time. */
function rememberEmoji(emoji) {
  try {
    const next = [emoji, ...readRecent().filter((item) => item !== emoji)].slice(0, 16)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // private mode: no "recent" row, nothing else breaks
  }
}

/** A small emoji palette. `onPick(emoji)` is called for the chosen one. */
export function EmojiPicker({ onPick }) {
  const [category, setCategory] = useState('smileys')
  const [recent] = useState(readRecent)
  const current = CATEGORIES.find((item) => item.key === category)

  const choose = (emoji) => {
    rememberEmoji(emoji)
    onPick(emoji)
  }

  return (
    <div className="flex w-72 flex-col" aria-label="Emoji">
      <div role="tablist" aria-label="Emoji groups" className="flex gap-0.5 border-b border-line p-1.5">
        {CATEGORIES.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={item.key === category}
            aria-label={item.label}
            title={item.label}
            onClick={() => setCategory(item.key)}
            className={cn(
              'flex size-8 flex-1 cursor-pointer items-center justify-center rounded-lg text-lg transition-colors',
              item.key === category ? 'bg-accent-tint' : 'hover:bg-page',
              focusRing,
            )}
          >
            {item.icon}
          </button>
        ))}
      </div>
      <div className="max-h-60 overflow-y-auto p-2">
        {recent.length > 0 && category === 'smileys' && (
          <>
            <p className="px-1 pb-1 text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">Recent</p>
            <EmojiGrid emojis={recent} onPick={choose} />
            <p className="px-1 pt-2 pb-1 text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">{current.label}</p>
          </>
        )}
        <EmojiGrid emojis={current.emojis} onPick={choose} />
      </div>
    </div>
  )
}

function EmojiGrid({ emojis, onPick }) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {emojis.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onPick(emoji)}
          className={cn('flex size-8 cursor-pointer items-center justify-center rounded-lg text-xl transition-transform hover:scale-110 hover:bg-page', focusRing)}
        >
          {emoji}
        </button>
      ))}
    </div>
  )
}
