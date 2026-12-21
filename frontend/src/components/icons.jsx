/**
 * Line icons from the VFI CRM design. All take `size` (px at the default 16px base) and inherit
 * the text colour. Drawn in rem, so they scale with the UI's base size (index.css).
 */
function Icon({ size = 20, strokeWidth = 1.7, children, ...props }) {
  const length = `${size / 16}rem`
  return (
    <svg
      width={length}
      height={length}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  )
}

export function EyeIcon(props) {
  return (
    <Icon {...props}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  )
}

export function EyeOffIcon(props) {
  return (
    <Icon {...props}>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      <path d="M4 4l16 16" />
    </Icon>
  )
}

export function MobileIcon(props) {
  return (
    <Icon {...props}>
      <rect x="6" y="2" width="12" height="20" rx="3" />
      <path d="M11 18h2" />
    </Icon>
  )
}

export function GridIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </Icon>
  )
}

export function UsersIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c1.9.7 3.1 2.4 3.5 5.2" />
    </Icon>
  )
}

export function PipelineIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="5" height="16" rx="1.5" />
      <rect x="10" y="4" width="5" height="11" rx="1.5" />
      <rect x="17" y="4" width="4" height="7" rx="1.5" />
    </Icon>
  )
}

export function ClockIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Icon>
  )
}

export function CalendarIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </Icon>
  )
}

export function StoreIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 9l1.5-5h13L20 9" />
      <path d="M4 9h16v2.5a2.7 2.7 0 0 1-5.3 0 2.7 2.7 0 0 1-5.4 0A2.7 2.7 0 0 1 4 11.5z" />
      <path d="M5.5 14v6h13v-6" />
    </Icon>
  )
}

/** A building with a bed: hotel leads. */
export function HotelIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 20V5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5V20" />
      <path d="M16 10h2.5A1.5 1.5 0 0 1 20 11.5V20" />
      <path d="M2.5 20h19" />
      <path d="M8 8h1M11 8h1M8 11.5h1M11 11.5h1" />
      <path d="M8.5 20v-3.5h3V20" />
    </Icon>
  )
}

export function MegaphoneIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 10v4h4l8 4V6L7 10z" />
      <path d="M19 9.5a4 4 0 0 1 0 5" />
    </Icon>
  )
}

export function ChartIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />
    </Icon>
  )
}

export function ShieldIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 3l8 3v6c0 4.5-3.4 7.8-8 9-4.6-1.2-8-4.5-8-9V6z" />
    </Icon>
  )
}

export function SlidersIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </Icon>
  )
}

export function SearchIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </Icon>
  )
}

export function BellIcon(props) {
  return (
    <Icon {...props}>
      <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
      <path d="M10 20a2 2 0 0 0 4 0" />
    </Icon>
  )
}

export function PlusIcon(props) {
  return (
    <Icon strokeWidth={2} {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  )
}

export function PhoneIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z" />
    </Icon>
  )
}

export function CheckCircleIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 12.5l2.7 2.7L16 9.8" />
    </Icon>
  )
}

export function MenuIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Icon>
  )
}

export function CloseIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M6 6l12 12M18 6L6 18" />
    </Icon>
  )
}

export function KeyIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="15" r="4" />
      <path d="M10.8 12.2L20 3M16 7l3 3M14 9l2 2" />
    </Icon>
  )
}

export function LogoutIcon(props) {
  return (
    <Icon {...props}>
      <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
      <path d="M10 17l-5-5 5-5M5 12h11" />
    </Icon>
  )
}

export function ChevronsUpDownIcon(props) {
  return (
    <Icon {...props}>
      <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />
    </Icon>
  )
}

export function ChevronDownIcon(props) {
  return (
    <Icon {...props}>
      <path d="M6 9l6 6 6-6" />
    </Icon>
  )
}

export function ChevronLeftIcon(props) {
  return (
    <Icon {...props}>
      <path d="M15 6l-6 6 6 6" />
    </Icon>
  )
}

export function ChevronRightIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 6l6 6-6 6" />
    </Icon>
  )
}

export function CopyIcon(props) {
  return (
    <Icon {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </Icon>
  )
}

export function CheckIcon(props) {
  return (
    <Icon strokeWidth={2} {...props}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </Icon>
  )
}

export function RefreshIcon(props) {
  return (
    <Icon {...props}>
      <path d="M20 11a8 8 0 0 0-14.6-4.5M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.6 4.5M20 20v-4h-4" />
    </Icon>
  )
}

export function PencilIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </Icon>
  )
}

export function LockIcon(props) {
  return (
    <Icon {...props}>
      <rect x="5" y="10" width="14" height="10" rx="2.5" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Icon>
  )
}

export function AlertIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5M12 16h.01" />
    </Icon>
  )
}

export function UserOffIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.3 0 2.5.3 3.5.9M16 15l5 5M21 15l-5 5" />
    </Icon>
  )
}

export function CopyPlusIcon(props) {
  return (
    <Icon {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2.5" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9M14.5 12v5M12 14.5h5" />
    </Icon>
  )
}

export function TrashIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </Icon>
  )
}

export function MapPinIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </Icon>
  )
}

export function DownloadIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19h14" />
    </Icon>
  )
}

export function MailIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
      <path d="m4.5 7.5 7.5 5.5 7.5-5.5" />
    </Icon>
  )
}

export function NoteIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M5 5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5v9.8a1.5 1.5 0 0 1-.44 1.06l-3.26 3.2a1.5 1.5 0 0 1-1.05.44H6.5A1.5 1.5 0 0 1 5 18.5z" />
      <path d="M9 9h6M9 12.5h4" />
    </Icon>
  )
}

export function InboxIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M4 13.5 6.2 6.3A2 2 0 0 1 8.1 5h7.8a2 2 0 0 1 1.9 1.3L20 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
      <path d="M4 13.5h4.5l1.2 2h4.6l1.2-2H20" />
    </Icon>
  )
}

export function UserPlusIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <circle cx="10" cy="8" r="3.5" />
      <path d="M3.5 19.5a6.5 6.5 0 0 1 11.6-4M18 14v6M15 17h6" />
    </Icon>
  )
}

export function TagIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M3.5 12.1V5a1.5 1.5 0 0 1 1.5-1.5h7.1a1.5 1.5 0 0 1 1.06.44l7.4 7.4a1.5 1.5 0 0 1 0 2.12l-7.1 7.1a1.5 1.5 0 0 1-2.12 0l-7.4-7.4a1.5 1.5 0 0 1-.44-1.06z" />
      <circle cx="8.5" cy="8.5" r="1.4" />
    </Icon>
  )
}

export function TransferIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M4 8h13M13.5 4.5 17 8l-3.5 3.5M20 16H7M10.5 12.5 7 16l3.5 3.5" />
    </Icon>
  )
}

export function XCircleIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m9.5 9.5 5 5M14.5 9.5l-5 5" />
    </Icon>
  )
}

export function PauseIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M9 6v12M15 6v12" />
    </Icon>
  )
}

export function PlayIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M8 5.5v13l10-6.5z" />
    </Icon>
  )
}

export function ShuffleIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M16 4h4v4M4 20 20 4M20 16v4h-4M15 15l5 5M4 4l5 5" />
    </Icon>
  )
}

export function BoltIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M13 3 5 13.5h6L10 21l8-10.5h-6z" />
    </Icon>
  )
}

export function FlaskIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M9.5 3.5h5M10.5 3.5v5.2L5.3 18a1.8 1.8 0 0 0 1.6 2.6h10.2a1.8 1.8 0 0 0 1.6-2.6l-5.2-9.3V3.5M8 14.5h8" />
    </Icon>
  )
}

export function MoreIcon(props) {
  return (
    <Icon strokeWidth={2.6} {...props}>
      <path d="M6 12h.01M12 12h.01M18 12h.01" />
    </Icon>
  )
}

export function MapIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 4 3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5L9 4z" />
      <path d="M9 4v13.5M15 6.5V20" />
    </Icon>
  )
}

export function RouteIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="5" r="2.5" />
      <path d="M8.5 19H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.5" />
    </Icon>
  )
}

export function NavigationIcon(props) {
  return (
    <Icon {...props}>
      <path d="M3 11 21 3l-8 18-2-8-8-2z" />
    </Icon>
  )
}

export function CameraIcon(props) {
  return (
    <Icon {...props}>
      <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </Icon>
  )
}

export function FlagIcon(props) {
  return (
    <Icon {...props}>
      <path d="M5 21V4M5 4h11l-2 4 2 4H5" />
    </Icon>
  )
}

export function CrosshairIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </Icon>
  )
}

export function UploadIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 16V4M7 9l5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
    </Icon>
  )
}

export function ListIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <circle cx="4.5" cy="6" r="1" />
      <circle cx="4.5" cy="12" r="1" />
      <circle cx="4.5" cy="18" r="1" />
    </Icon>
  )
}

export function TimerIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l2.5 2.5M10 2h4" />
    </Icon>
  )
}

export function SunriseIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 3v4M5.6 9.6 4.2 8.2M18.4 9.6l1.4-1.4M3 17h2M19 17h2M2 21h20" />
      <path d="M7 17a5 5 0 0 1 10 0" />
    </Icon>
  )
}

export function ArrowUpIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </Icon>
  )
}

export function ArrowDownIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M18 13l-6 6-6-6" />
    </Icon>
  )
}

export function GripIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="6" r="1" />
      <circle cx="15" cy="6" r="1" />
      <circle cx="9" cy="12" r="1" />
      <circle cx="15" cy="12" r="1" />
      <circle cx="9" cy="18" r="1" />
      <circle cx="15" cy="18" r="1" />
    </Icon>
  )
}

export function ShieldCheckIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 3l8 3v6c0 4.5-3.4 7.8-8 9-4.6-1.2-8-4.5-8-9V6z" />
      <path d="M8.5 12.2l2.4 2.3 4.6-4.8" />
    </Icon>
  )
}

export function BoxIcon(props) {
  return (
    <Icon {...props}>
      <path d="M21 8l-9-5-9 5v8l9 5 9-5z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </Icon>
  )
}

export function ContactIcon(props) {
  return (
    <Icon {...props}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <circle cx="9" cy="11" r="2.3" />
      <path d="M5.5 16.5c.6-1.6 1.9-2.4 3.5-2.4s2.9.8 3.5 2.4M15 10h3M15 13.5h3" />
    </Icon>
  )
}

export function FileIcon(props) {
  return (
    <Icon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </Icon>
  )
}

export function TicketIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5V10a2 2 0 0 0 0 4v2.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5V14a2 2 0 0 0 0-4z" />
      <path d="M14 6v2.5M14 11v2M14 15.5V18" />
    </Icon>
  )
}


export function BagIcon(props) {
  return (
    <Icon {...props}>
      <path d="M5 8h14l-1 12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1z" />
      <path d="M9 10V6a3 3 0 0 1 6 0v4" />
    </Icon>
  )
}

export function ExternalLinkIcon(props) {
  return (
    <Icon {...props}>
      <path d="M14 4h6v6M20 4l-9 9" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </Icon>
  )
}

export function ChatIcon(props) {
  return (
    <Icon {...props}>
      <path d="M20 11.5a8 8 0 0 1-11.6 7.2L4 20l1.3-4.2A8 8 0 1 1 20 11.5z" />
      <path d="M9 10h6M9 13.5h4" />
    </Icon>
  )
}

export function SendIcon(props) {
  return (
    <Icon {...props}>
      <path d="M21 3 10.5 13.5" />
      <path d="M21 3l-6.5 18-4-7.5L3 9.5z" />
    </Icon>
  )
}

export function PaperclipIcon(props) {
  return (
    <Icon {...props}>
      <path d="M20.5 11.5 12 20a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6l8.2-8.2" />
    </Icon>
  )
}

/** Two ticks: delivered (and, coloured, read) on a WhatsApp message. */
export function DoubleCheckIcon(props) {
  return (
    <Icon {...props}>
      <path d="M2 12.5l4.5 4.5L15 8.5" />
      <path d="M11.5 16l1 1L22 8.5" />
    </Icon>
  )
}

/** AI: sparkles. */
export function SparkleIcon(props) {
  return (
    <Icon {...props}>
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </Icon>
  )
}

/** A smiling face: add a reaction or an emoji. */
export function SmileIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14a4.2 4.2 0 0 0 7 0" />
      <path d="M9 9.5h.01M15 9.5h.01" strokeWidth={2.4} />
    </Icon>
  )
}

/** Reply to a message. */
export function ReplyIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9.5 5 4 10.5 9.5 16" />
      <path d="M4 10.5h9a6.5 6.5 0 0 1 6.5 6.5v2" />
    </Icon>
  )
}

/** An arrow leaving to the right: forward a message. */
export function ForwardIcon(props) {
  return (
    <Icon {...props}>
      <path d="M14.5 5 20 10.5 14.5 16" />
      <path d="M20 10.5h-9A6.5 6.5 0 0 0 4.5 17v2" />
    </Icon>
  )
}

export function PinIcon(props) {
  return (
    <Icon {...props}>
      <path d="M9 4h6l-1 6 3.5 3.5V15h-11v-1.5L10 10z" />
      <path d="M12 15v5" />
    </Icon>
  )
}

/** A bell with a line through it: muted. */
export function BellOffIcon(props) {
  return (
    <Icon {...props}>
      <path d="M8.7 4.3A6 6 0 0 1 18 9c0 2.6.6 4.4 1.3 5.5M6 9c0 5-2 6.5-2 6.5h11" />
      <path d="M10.3 19a2 2 0 0 0 3.4 0M3 3l18 18" />
    </Icon>
  )
}

export function InfoIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.8h.01" strokeWidth={2.2} />
    </Icon>
  )
}

/** A clock face: waiting to send. */
export function ClockSmallIcon(props) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  )
}

/** Staff messages: two speech bubbles (WhatsApp keeps the single round one). */
export function MessagesIcon(props) {
  return (
    <Icon {...props}>
      <path d="M15.5 9.5V6.8A2.8 2.8 0 0 0 12.7 4H5.8A2.8 2.8 0 0 0 3 6.8v4.4A2.8 2.8 0 0 0 5.8 14H6v3l3.4-3" />
      <path d="M9.5 10v3.2a2.8 2.8 0 0 0 2.8 2.8h2.3l3.4 3v-3h.2a2.8 2.8 0 0 0 2.8-2.8V10a2.8 2.8 0 0 0-2.8-2.8h-5.9A2.8 2.8 0 0 0 9.5 10z" />
    </Icon>
  )
}

export function HelpIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.4a2.5 2.5 0 0 1 4.86.83c0 1.67-2.46 2.27-2.46 3.77" />
      <path d="M12 16.9h.01" strokeWidth={2.4} />
    </Icon>
  )
}

export function LightbulbIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M9 17.5h6M10 20.5h4" />
      <path d="M12 3.5a5.5 5.5 0 0 0-3.2 9.98c.5.36.7.9.7 1.47v.55h5v-.55c0-.57.2-1.11.7-1.47A5.5 5.5 0 0 0 12 3.5z" />
    </Icon>
  )
}

export function ThumbUpIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M7.5 10.5v9h-3v-9z" />
      <path d="M7.5 10.5 11 4a2 2 0 0 1 2.9 2.2l-.7 3.3h5.1a2 2 0 0 1 2 2.4l-1.3 6a2 2 0 0 1-2 1.6H7.5" />
    </Icon>
  )
}

export function ThumbDownIcon(props) {
  return (
    <Icon strokeWidth={1.8} {...props}>
      <path d="M7.5 13.5v-9h-3v9z" />
      <path d="M7.5 13.5 11 20a2 2 0 0 0 2.9-2.2l-.7-3.3h5.1a2 2 0 0 0 2-2.4l-1.3-6a2 2 0 0 0-2-1.6H7.5" />
    </Icon>
  )
}
