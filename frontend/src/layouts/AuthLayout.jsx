import { BrandMark } from '../components/BrandMark'

/**
 * Two-panel layout for signed-out screens: a tinted brand panel on the left,
 * the form on the right. The panels stack on narrow screens.
 *
 * @param {string} title        Browser tab title
 * @param {string} headline     Big statement in the brand panel
 * @param {string} description  Supporting paragraph under the headline
 * @param {ReactNode} aside     Optional cards under the description (hidden on small screens)
 */
export function AuthLayout({ title, headline, description, aside, children }) {
  return (
    // Sign-in screens stay in the Light theme, whatever theme the app is in.
    <div data-theme="light" data-mode="light" className="flex min-h-screen flex-wrap gap-4 bg-page p-4">
      {title && <title>{title}</title>}
      <section className="relative flex grow basis-130 flex-col justify-between gap-10 overflow-hidden rounded-panel bg-accent-tint px-6 py-7 md:px-13 md:py-11">
        <div aria-hidden="true" className="absolute -top-35 -right-35 size-105 rounded-full bg-surface/50" />
        <div aria-hidden="true" className="absolute -bottom-30 -left-22.5 size-75 rounded-full bg-surface/40" />

        <BrandMark size="lg" className="relative" />

        <div className="relative flex max-w-130 flex-col gap-7">
          <div className="flex flex-col gap-3.5">
            <p className="text-[2.5rem] leading-[1.12] font-bold tracking-[-0.03em]">{headline}</p>
            <p className="text-base leading-[1.6] text-ink-3">{description}</p>
          </div>
          {aside && <div className="hidden flex-col gap-2.5 md:flex">{aside}</div>}
        </div>

        <p className="relative text-[0.78125rem] text-ink-3">© 2026 VFI Group · For internal use only</p>
      </section>

      <section className="flex grow basis-110 items-center justify-center rounded-panel border border-line bg-surface px-6 py-10">
        {children}
      </section>
    </div>
  )
}
