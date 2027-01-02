<!--
How to use the CRM, for staff. Orbi answers "how do I…" questions from this file (its crm_help tool
reads one or two sections at a time). Each section starts with
"## key | Title | words people use | permissions". The permissions are optional: a section with some
is only offered to people with ANY of them (everyone else never sees it, not even through Orbi).
Keep it short and plain, use the button names exactly as they appear on screen, and say who can do
what. Update it when a screen changes (docs/orbi.md).
-->

## leads | Finding and opening leads | leads list, search, filter, tabs, mine, unassigned, open a lead | lead.view

- **Leads** in the left menu lists the leads you can see: your own if you are a sales executive, your team's or region's if you lead one.
- Tabs across the top: **All leads**, **My leads** (managers who also work leads find it under Leads in the menu too), **Unassigned**, **Fresh**, **Follow-ups**, **Future**, **Re-enquired**, and **History** (old imported leads).
- Filters: source, brand, lead type, status, owner, team and the date received ("Any time", "Today", "Last 7 days", or your own dates).
- Search finds a lead by the start of a name, or by a full phone number. Press ⌘K / Ctrl+K anywhere to jump to the search box in the top bar.
- Click a lead to open it on the right: enquiry details, progress, WhatsApp chat and timeline.

## statuses | Lead statuses | status, fresh, follow up, contacted, interested, future, re-enquired, sale, junk, close a lead | lead.view

- **Fresh**: new enquiry, not worked yet.
- **Follow up**: call back later (needs a call-back date).
- **Contacted**: you've spoken to the customer. (Interested was replaced by Contacted on 22 Dec 2026.)
- **Future**: buying later (needs a date).
- **Re-enquired**: the person enquired again.
- **Sale**: order won, the lead is closed. Choosing Sale asks what they bought: the product (from the brand's list, or typed when it isn't there), size, quantity and price each; the total is worked out.
- **Junk**: closed, with a reason: did not enquire, budget issue, long-time mattress, not reachable (6 calls), or other (with a note).
- To change it, open the lead and press **Change status** (needs permission to update leads).

## calls | Logging a call | log call, call, called, not answered, busy, outcome, call customer, click to call, myoperator | lead.view

- Open the lead and press **Log call**.
- Pick what happened: Connected, Not answered, Busy, Switched off / not reachable, or Wrong number. You can change the status and set a call-back time in the same step, then **Save call**.
- Calls you log count on the Dashboard and in your performance.
- Calling from the CRM (once your brand is set up and you're linked on the IVR desk): press **Call** next to the number. Your own phone rings first; pick up and the customer is connected, seeing the brand's number. When the call ends, **Log call** opens with the outcome filled in. The call, talk time and recording show under **Calls** on the lead. Brand not set up, or you have no MyOperator user for that brand? **Call** opens your phone's dialler instead. Either way it is one tap: you don't have to show the number first (the eye button shows it, if you need it).

## followups | Follow-ups and call-backs | follow up, call back, reminder, due, overdue | lead.view

- When you set **Follow up** or **Future**, you choose the date and time to call back.
- The **Follow-ups** tab in Leads shows call-backs due today and overdue, most overdue first. The Dashboard shows them too.
- Ask Orbi "what's on my day?" to see what is due and overdue.

## sales | Sales and My customers | sale, sold, what was sold, price, amount, my customers, my sales, customers I sold to, correct a sale | lead.view

- Mark a lead **Sale** with **Change status** (or after **Log call**): pick each product from the list (or "Not in the list: type the name"), its size, quantity and price each, then add remarks and save. **Add another product** for more than one.
- The lead then shows "Sold for ₹…" with what was bought. The person who sold it can press **Correct** for 24 hours; after that a manager can.
- **My customers** in the left menu lists the people you sold to, with what they bought, the amount and the date, and totals (sales, amount, pieces) for the time you choose. Managers see their team's sales there (the page is called "Customers & sales") with who sold each one. Click a row to open the lead.
- Each buyer also becomes a customer in the CRM (one per phone number), so service staff can find their purchase.

## add-lead | Adding a lead by hand | add lead, new lead, create lead, manual lead | lead.create

- Press **Add lead** on the Leads page or the Dashboard (needs permission to add leads).
- Fill in the name, phone, brand and what they are interested in. If the phone already has an open lead for that brand, the CRM adds it to that lead instead of making a duplicate.

## assign | Assigning leads | assign, reassign, give lead, owner, distribution, round robin, unassigned | lead.view

- People who can assign leads (team leads, managers, admins) open a lead and press **Assign**, or tick several leads in the list and use the bar at the bottom.
- If you can assign leads, ask Orbi “Move today’s leads from Neha to Puja.” Review the names and count and press **Confirm assignment**. This moves up to 100 open leads received today in your scope. Ownership stays changed after today. Future leads are unaffected.
- New leads are shared out automatically by **Distribution** (round robin within each brand team) when it is switched on. Leads waiting for an owner are in the **Unassigned** tab.

## transfer | Transferring a lead to a teammate | transfer, hand over, give to colleague, accept transfer | lead.view

- Open the lead and press **Transfer**, pick a teammate and add a note if you like.
- The teammate must **accept** it (they get a notification). Until then the lead stays yours, and you can cancel the request.

## dashboard | The Dashboard | dashboard, numbers, charts, conversion, report | lead.view

- **Dashboard** shows new leads, calls, sales and conversion for today, 7, 30 or 90 days, with charts by day, source and brand, your follow-ups and the latest leads.
- Pick a brand at the top to see just that brand. Numbers are limited to what you can see.

## whatsapp | WhatsApp chats | whatsapp, chat with customer, reply, template, 24 hours | lead.view

- WhatsApp messages from customers become leads automatically, for the brand number they wrote to.
- Open a lead and use its **WhatsApp** section, or **WhatsApp** in the menu for all your chats.
- You can send free text and files only within 24 hours of the customer's last message. After that, only an approved template can be sent.
- Reading the chat needs permission to view the lead; replying needs permission to update it.
- When a brand's AI assistant answers chats by itself, the chat shows "AI is chatting with this customer". Press **Take over** to reply yourself: the AI steps back and writes a one-line summary of the chat above the message box (**Summarise chat** gets one later). If the customer is then left waiting (15 minutes by default), the AI answers so they aren't ignored, and you get a notification.

## whatsapp-templates | WhatsApp templates | template library, new template, approved template, submit template to meta | whatsapp.manage, whatsapp.templates

- **WhatsApp → Templates** lists each brand's message templates with WhatsApp's approval status and a preview.
- People with permission to manage templates press **New template**, write it, and submit it. WhatsApp decides whether it is approved; only approved templates can be sent.

## whatsapp-history | Importing old WhatsApp chats | import chat history, convertway history, old chats, csv, roll back import | whatsapp.history.import

- **WhatsApp → Settings → Import chat history**: pick the brand, choose its ConvertWay CSV files and upload. Each file gets a dry run first; press **Import** when the preview is right.
- Importing sends nothing, makes no leads and changes no consent. **Roll back** on a file takes its messages out again.
- Old messages show in the lead's WhatsApp chat as **ConvertWay history**. **Imported chats** lists everyone, also people without a lead.

## whatsapp-audience | WhatsApp audience and segments | audience, segment, consent, opt out, stop, do not contact, import contacts, tags | audience.view

- **WhatsApp → Audience & Segments** has the brand's contacts, segments (saved groups), tags, imports and the **Suppression list** (people who opted out or must not be contacted).
- **New segment** makes a group from conditions (it keeps itself up to date) or from people you pick.
- **Import contacts** adds people from a CSV or Excel file. Imported people are **not** opted in: consent has to be recorded separately, with evidence.
- A customer who sends only STOP is opted out of that brand's marketing at once. Their lead and chat go on as usual, and you can still reply.

## whatsapp-campaigns | WhatsApp campaigns | campaign, bulk whatsapp, broadcast, marketing message, launch, approve campaign | campaign.view

- **WhatsApp → Campaigns** sends an approved template to a segment or an imported file. The steps: Details, Template, Audience, Personalise and Review, then **Send for approval**.
- Someone else has to approve it, and then a person with launch permission presses **Launch**. A running campaign can be paused, resumed or cancelled.
- Only people who agreed to WhatsApp messages get it. The review step shows how many are left out and why.
- Costs shown are the CRM's own calculation, not WhatsApp's bill.

## messages | Messages (staff chat) | message colleague, chat, group, send message, staff chat

- **Messages** in the top bar is the chat for staff: direct chats and groups (3 to 100 people).
- You can reply, react, send photos and PDFs (up to 5, 4 MB each), edit your message for 24 hours, delete it, pin, mute and search.
- ✨ in the message box fixes or improves what you typed before you send it.
- You can also ask Orbi to write a message for you: Orbi shows it, and it is sent only when you press Send.

## notifications | Notifications | notification, bell, alerts, unread

- The bell in the top bar shows leads given to you, transfer requests and other alerts (visits, tickets, WhatsApp). Click one to open what it is about.

## account | Your account, password and theme | password, change password, theme, dark mode, sign out, profile, appearance, photo, profile picture, avatar

- Click your name at the top right to open your account.
- **Add photo** (or click your picture) sets your profile photo: choose a picture, check the preview, press **Save photo**. The middle square is used. **Change photo** and **Remove** are next to it. Everyone sees it next to your name.
- **Appearance** changes the theme (light and dark styles).
- **Change password**, and **Sign out of all devices** if you think someone else used your account.
- **My performance** shows your own numbers.
- You can also sign in with a 6-digit code sent to your email instead of your password ("Sign in with an email code" on the login page).

## ivr | IVR desk (phone calls) | ivr, phone call lead, missed call, call desk | ivr.desk.manage, ivr.desk.work, lead.view

- Leads from phone calls (IVR) go to the **IVR desk** first. The desk team works them and hands them over to sales; then they show in Leads like any other lead.
- The **Missed IVR** tab lists missed calls to call back.

## visits | Field visits and My day | field visit, my day, check in, dealer visit, beat plan, travel plan, team map | visit.field, visit.view, visit.manage

- Field executives start on **My day**: start the day, check in at a shop with a live photo (location is recorded), write feedback, then check out. One open visit at a time, today's visits only.
- **Add a shop** in My day adds a new dealer where you stand.
- Managers see **Visits**, **Team map**, **Dealers** and **Beat plans** for their scope, schedule visits and approve beat plans. Travel plans can be uploaded from Excel.

## dealers | Dealers and stores | dealer, store, shop, retailer, partner | visit.field, visit.view, visit.manage

- **Dealers** lists the shops and their assigned executives (within your scope). People who manage visits can add, edit and import dealers.

## tickets | Service tickets | ticket, complaint, service, warranty claim, pick-up, close ticket | service.work, service.manage

- **Tickets** is for complaints and service. Log one with **New ticket**: who it is from, the phone, the product and the nature of the complaint.
- Stages: New, In Progress, Assigned, Visited, Follow Up, Reopened; waiting stages (Packed Images Pending, Pending from customer) pause the time limit; pick-up stages; and Closed (with an outcome).
- People who work tickets take tickets from their team's queue; service managers assign them and see every ticket in their scope.

## customers | Customers, warranties and products | customer, warranty, product, register warranty, order | customer.view, customer.manage, service.work, service.manage, claim.approve, claim.approve.goodwill

- **Customers**, **Warranties** and **Products** are under Account management. Contact details are hidden unless you are allowed to see them.
- People who work service can add customers and register warranties. Online orders from the brand websites come in automatically.

## orbi | About Orbi | orbi, what can you do, help, voice, mic, speak

- Orbi answers questions about your leads (counts, lists and charts, with a link to the same list in Leads), finds colleagues, writes messages for you to check and send, and explains how to use the CRM.
- Orbi only sees what you can see, never phone numbers or emails, and never sends anything by itself.
- Tap the mic to speak (Chrome, Edge, Safari and Android), and the speaker button to hear answers read out.
- **Hey Orbi** (Developers only for now; for everyone else it's switched off): click your name at the top right (Account) and switch on **Hey Orbi** under Orbi, then allow the microphone. Say “Hey Orbi, what’s on my day?” while the CRM tab is on screen. It stays on in that browser until you switch it off there or sign out. Your browser may send surrounding audio to its speech service. It works in Chrome, Edge and Safari, not Firefox.

## help | Getting help, FAQs and feedback | help, faq, stuck, problem, bug, suggestion, feedback, idea, contact developer

- **Help** in the left menu has answers to common questions (search them), a help bot for "how do I…" questions, and **Send feedback**.
- **Send feedback** sends a suggestion, an improvement idea or a problem straight to the developer, with an optional screenshot. **My feedback** shows what you sent and the developer's reply.
- Still stuck? Press **Message the developer** on the Help page: it opens a chat with the developer in Messages. When the help bot can't answer, **Send this question to the developer** sends the question so it can be added to the FAQs.
- **What's new** on the Help page lists recent changes; Help in the left menu shows "new" when there is something. **Take the tour** shows the main parts of the CRM again.

## distribution | Distribution (sharing out new leads) | distribution, auto assign, round robin, open lead limit, office hours | lead.distribution.manage

- **Distribution** in the left menu switches automatic sharing of new leads on or off and shows what it did.
- New leads are given out in turn (round robin) to the active members of each brand's team, up to each person's open-lead limit, during office hours. Leads it can't give out wait in **Unassigned**.

## users | Users, roles and teams | add user, new user, deactivate, role, permissions, team, region, reset password | user.view, user.manage, role.manage, org.manage

- **Users and roles** (Admin) has tabs **Users**, **Roles**, **Teams** and, for some, **Activity logs**.
- **Integrations** (email, the online stores, Facebook pages) is under **Developer**, for the Developer only.
- **Add user** on the Users tab creates an account. The person gets an email to set their own password, and you can also share the temporary password shown.
- Switching a user off signs them out, and their open leads go back to the queue to be shared out again.
- **Roles** decide what people can do (permissions) and how much they see (their own, their team's, their region's or everything). Teams and regions are on the **Teams** tab.
- One person can take leads for two brands: edit the user and tick the other team under **Also takes leads for**, or use **Add people** on the Teams tab with **Keep their current team too**.

## activity | Activity logs | activity log, audit, who changed, who signed in, history of changes | audit.view

- **Activity logs** (under Users and roles) lists who did what and when: sign-ins, changes to leads, users, roles and settings.

## ai-settings | AI assistant settings and costs | ai settings, whatsapp ai, auto reply, ai cost, credit, orbi settings | ai.manage

- **WhatsApp → AI assistant** sets the WhatsApp AI per brand (Off, Suggest or Auto-reply), its instructions and limits, and Orbi (switch, daily questions, and which roles can use it).
- **Usage & credit** shows what the AI costs and the estimated credit left.

## emails | Emails to staff | announcement, email everyone, send update, rollout, welcome email | welcome.send

- **Developer → Emails → Announcements**: write a subject and message (a blank line for a new paragraph, "- " for a list, **two stars** for bold), add a button to a CRM page if you like, choose everyone or some roles, look at the preview, **Send me a test**, then **Send to … people**. It goes out in the background; **Sent** lists each one with how many got it. Tick "Also put it on What's new" to show it on the Help page too (only when sending to everyone).
- **Developer → Emails → Welcome email**: the welcome guide made for each role; preview, test and send.

## fresh-start | Fresh start | fresh start, hide old leads, clean start | lead.fresh_start

- **Developer → Fresh start** gives the CRM a clean start: every lead moves to History, so the working lists, queues and the dashboard start empty. Old leads come back by themselves when the customer enquires again or someone gives the lead to a person. Admin, Super Admin and Developer can still open them under Leads → History. Nothing is deleted; Undo on the same page moves them back, and it can send everyone the welcome email.

## help-content | Feedback, FAQs and What's new | feedback inbox, edit faq, add question, whats new, post a note, help bot questions, help contact | feedback.manage

- **Developer → Feedback** lists what staff sent from the Help page: set a status (New, Seen, Planned, Done, Not now) and reply; they see it under My feedback. The top of the page chooses who "Message the developer" opens a chat with.
- **Developer → Help content** has three tabs. **Questions and answers**: add, edit, hide or move FAQs, and choose who sees each one. **What's new**: **Post a note** after an update; everyone it's for sees "new" on Help. **Help bot**: how many questions it answered or couldn't, 👍 / 👎, and the questions people sent; **Add to FAQ** turns one into a question.
