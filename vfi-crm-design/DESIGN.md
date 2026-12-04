# VFI CRM: design handoff

Three screens: `Dashboard.dc.html`, `Login.dc.html`, `Signup.dc.html`.

## How to read the .dc.html files
- Each file is HTML with inline styles. The inline styles are the source of truth for spacing, radius and colour.
- `{{name}}` is a value returned from `renderVals()` in the `<script type="text/x-dc">` block at the bottom.
- `<sc-for list="{{items}}" as="item">` is a loop (`items.map`).
- `<sc-if value="{{flag}}">` is a conditional render.
- `<x-dc>`, `<helmet>` and `support.js` belong to the design tool's runtime. Ignore them.
- Every name, number and phone number is sample data.

## Tokens
| Token | Value |
|---|---|
| Font | Plus Jakarta Sans, weights 400 to 800 |
| Page background | `#F6F6FB` |
| Surface | `#FFFFFF` |
| Border | `#EEEEF4` (dividers `#F1F1F6`) |
| Text | `#1D1B2F` / secondary `#3F3E55` / muted `#6B6A80` |
| Accent | `#5856D6` (hover `#4442B8`) |
| Accent tint | accent at 9% alpha (`#5856D617`), for the active nav item, the Call and Assign buttons, and the banner |
| Input fill | `#F8F8FB` with border `#E6E6EF`; focus border `#8C8AF0` and ring `#E6E5FB` |
| Card shadow | `0 1px 2px rgba(29,27,47,.04), 0 10px 30px -14px rgba(29,27,47,.10)` |
| Radius | cards 22 to 24px, page panels 28px, buttons and inputs 14px, pills 999px |
| Minimum control height | 44px |

## Soft palette (background / text)
| Name | Background | Text | Used for |
|---|---|---|---|
| Lavender | `#EEEDFC` | `#4B49C8` | Meta, Contacted |
| Sky | `#E7F1FC` | `#2563A8` | New |
| Peach | `#FDEFE6` | `#A0501A` | Google, Visit booked |
| Mint | `#E4F5EE` | `#1F7A5C` | Website, Converted, positive change |
| Rose | `#FCEBEF` | `#B4294F` | Overdue, negative change |
| Neutral | `#F1F1F6` | `#3F3E55` | Lost, neutral |
| Yellow | `#FFF6DB` | `#8A5A00` | Sample-data badge |

## Chart colours
| Source | Colour |
|---|---|
| Meta | `#6E6BE8` |
| Google | `#F5B68A` |
| Website | `#4FB394` |

## Behaviour
- Dashboard: the brand chips and the Today / 7 days / 30 days switch are selectable. The KPI values change with the range.
- Login: show/hide password. Sign in goes to the dashboard. The "Request access" link goes to Signup.
- Signup: "Request access" swaps the form for a "Request sent" state. Accounts are approved by an admin, who assigns the role.
- Layout: the sidebar and content area wrap and stack on narrow screens. The leads table scrolls horizontally.
