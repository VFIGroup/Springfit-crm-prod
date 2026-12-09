import { cn } from "../lib/cn";
import { VfiLogo, VfiMark, VFI_NAVY } from "./VfiLogo";

const SIZES = {
  // Login / request-access side panel, loading screen
  lg: { logo: "h-12 text-[1.1rem]", mark: "size-11" },
  // Dashboard sidebar
  md: { logo: "h-10 text-[0.95rem]", mark: "size-9" },
};

/**
 * The VFI Group logo.
 *
 * @param {boolean} compact  Show only the starburst (collapsed sidebar); the name stays for screen readers
 */
export function BrandMark({ size = "md", compact = false, className }) {
  const styles = SIZES[size];
  if (compact) {
    return (
      <div
        className={cn("flex items-center", className)}
        style={{ color: VFI_NAVY }}
      >
        <VfiMark className={cn("flex-none", styles.mark)} />
        <span className="sr-only">VFI Group CRM</span>
      </div>
    );
  }
  return <VfiLogo className={cn(styles.logo, className)} />;
}
