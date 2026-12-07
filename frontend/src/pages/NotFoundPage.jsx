import { BrandMark } from '../components/BrandMark'
import { ButtonLink } from '../components/ui/ButtonLink'

export function NotFoundPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-page p-4">
      <title>VFI CRM · Page not found</title>
      <div className="flex w-full max-w-110 flex-col items-start gap-5 rounded-section border border-line bg-surface p-8 shadow-card">
        <BrandMark />
        <div className="flex flex-col gap-2">
          <h1 className="text-2xl font-bold tracking-tight">Page not found</h1>
          <p className="text-[0.90625rem] leading-[1.55] text-muted">
            The page you're looking for doesn't exist or has moved.
          </p>
        </div>
        <ButtonLink to="/dashboard">Go to dashboard</ButtonLink>
      </div>
    </main>
  )
}
