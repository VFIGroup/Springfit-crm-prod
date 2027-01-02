# VFI CRM

Lead CRM (Express 5 + Mongoose in `backend/`, React 19 + Vite + Tailwind v4 in `frontend/`).

## Module docs

Each larger module has a doc in `docs/`. Read it before changing that module, and update it
(including its "Changes" list) in the same commit:

- `docs/dashboard.md`: the Lead dashboard (numbers, charts, scope) and the top bar.
- `docs/leads.md`: duplicate leads, returning customers, merge, staff who leave, the fresh start.
- `docs/field-visits.md`: dealers, visits, beat plans, travel plans, My day, team map.
- `docs/account-management.md`: customers, products, warranties, customer import, tickets
  (claims, approvals and service reports next).
- `docs/sign-in-and-activity.md`: password and email-code sign-in, Admin → Activity logs, signed-in
  devices.
- `docs/whatsapp.md`: WhatsApp chats (Cloud API): chats becoming leads, the inbox, replies,
  templates (replaces Convertway).
- `docs/whatsapp-templates.md`: WhatsApp templates: sending with header files and CRM values, the
  Template service for Campaigns and Automations, the editor, analytics.
- `docs/whatsapp-audience.md`: WhatsApp → Audience & Segments: contacts, segments, tags, imports,
  consent and do-not-contact, and the audience contract for Campaigns.
- `docs/whatsapp-campaigns.md`: WhatsApp → Campaigns: broadcasts with approval, scheduling, budget,
  the sending engine, delivery tracking and reports; template and audience contracts.
- `docs/whatsapp-automations.md`: WhatsApp → Automations: Shopify and CRM triggers (what is available
  and what needs an integration), the builder, approval, consent and sending rules, the engine,
  shopping reminders (checkouts, website code, activation per brand).
- `docs/whatsapp-pricing.md`: what WhatsApp messages cost: Meta's rate cards, estimated, calculated and
  Meta-reported amounts, budgets, adding a new rate card.
- `docs/whatsapp-history.md`: WhatsApp → Settings → Import chat history: old ConvertWay chats from CSV
  exports (dry run, duplicates, rollback, space). `docs/whatsapp-history-media.md`: proposal for their files.
- `docs/whatsapp-marketing.md`: templates, audience and campaigns together: opt-outs, roles, database,
  going live, rollback, the sandbox.
- `docs/chat.md`: Messages, the staff chat: direct chats and groups, reactions, files, live delivery,
  the AI writing helper.
- `docs/orbi.md`: Orbi, the AI helper on every page: data questions with charts, people, message
  drafts, CRM help, voice, cost limits, who can use it, privacy.
- `docs/calls.md`: calling customers from the CRM through MyOperator (click to call), the call bar,
  outgoing calls on the lead, setup.
- `docs/ai-calls.md`: the Bolna AI that answers calls and calls new enquiries, per brand: switches,
  matching, who may be called, setup.
- `docs/profile-photos.md`: profile photos (set, change, remove your own; where they show).
- `docs/backups.md`: automatic backups to S3, restore tests, keys, retention, alerts, Developer →
  Backups. `docs/disaster-recovery.md`: getting the CRM back after a loss.
- `docs/help.md`: the Help tab (FAQs, What's new, help bot, message the developer, feedback), the
  first-login tour, Developer → Feedback and Help content, the welcome email. For a release staff
  will notice, add a short note to `backend/src/modules/help/whats-new.md`.

## Checks before a commit

- Backend: `npx prettier --write src tests`, `npx eslint src tests scripts`, `npm test`.
- Frontend: `npx vite build`, `npx oxlint src`, `npm run check:themes`, `npm run check:layout`.

## Public repository

Never commit secrets, `.env` files, staff lists, passwords, customer or dealer contact details,
or uploaded spreadsheets. Tests and examples use made-up data (`example.com`, `demo.test`).
