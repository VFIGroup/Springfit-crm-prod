<!--
Frequently asked questions, shown on the Help page and read by the help bot.
"# group | Title" starts a group. "## Question | permissions" starts a question; the permissions are
optional (a question with some shows only to people with ANY of them). The answer follows, in plain
words, with button names exactly as on screen.
This file is the starting set: a question here that the database doesn't have yet is added when the
server reads the FAQs (after a deploy). Once added, the Developer edits it in Developer → Help content
and the app keeps their version, so a later change here doesn't reach it: edit it in the app (or add
the corrected question as a new one). See docs/help.md.
-->

# leads | Leads

## Why can't I see some leads? | lead.view

You see the leads your role allows: your own if you are a sales executive, your team's or region's if you lead one. Since the fresh start, older leads are in History: you see leads that came in after it, plus older customers who enquired again or were given to you. Ask your manager if a lead you need is missing.

## How do I find a lead? | lead.view

Open **Leads** and type the start of the name, or the full phone number, in the search box. Press ⌘K / Ctrl+K on any page to jump to search. Use the tabs (Mine, Fresh, Follow-ups…) and filters to narrow the list.

## How do I change a lead's status? | lead.update

Open the lead and press **Change status**. Follow up and Future need a call-back date. Junk needs a reason. Sale and Junk close the lead.

## How do I mark a lead as Sale? | lead.update

Open the lead and press **Change status** (or **Log call**), choose **Sale**, then fill in what they bought: pick the product from the list (or choose "Not in the list: type the name"), the size, the quantity and the price each. Press **Add another product** if they bought more than one thing. Write remarks and save. The lead shows "Sold for ₹…" with what was bought.

## I made a mistake in a sale. How do I fix it? | lead.update

Open the lead and press **Correct** next to "Sold for ₹…". You can correct your own sale for 24 hours; after that, ask your manager.

## Where do I see the customers I sold to? | lead.view

**My customers** in the left menu lists everyone you sold to, what they bought, the amount and the date, with totals for the time you choose. Managers see their team's sales there.

## How do I log a call? | lead.update

Open the lead and press **Log call**. Choose what happened (Connected, Not answered, Busy, Switched off / not reachable or Wrong number), optionally change the status and set a call-back time, then **Save call**.

## Where are my call-backs for today? | lead.view

The **Follow-ups** tab in Leads lists call-backs due today and overdue, most overdue first. The Dashboard shows them too, or ask Orbi "what's on my day?".

## The same customer enquired again. Will I get a duplicate lead? | lead.view

No. If they already have an open lead for that brand, the new enquiry is added to it ("Enquired 2 times") and the owner gets a notification and an email. If their last lead was closed (Sale or Junk), the new lead goes straight back to the person who had it.

## What does "Duplicate?" on a lead mean? | lead.view

It has the same email as another open lead of that brand, but a different phone number. Open it: under **Same person** you can see the other lead and press **Merge into this lead** if it really is the same person.

## How do I give a lead to a teammate? | lead.transfer

Open the lead and press **Transfer**, choose the teammate and add a note. They must accept it; until then the lead stays yours and you can withdraw the request.

## Why did a lead come back to me? | lead.view

A customer you dealt with before (Sale or Junk) enquired again, so the CRM gave the new lead to you. The notification says "{name} is back".

# whatsapp | WhatsApp

## Why can't I type a message in a WhatsApp chat? | lead.view

WhatsApp only allows free messages within 24 hours of the customer's last message. After that, press **Send a template** to send an approved template; once they reply, you can chat freely again.

## What is "AI is chatting with this customer"? | lead.view

Some brands have an AI assistant that answers new WhatsApp chats. Press **Take over** to reply yourself: the AI steps back. If the customer is then left waiting (15 minutes by default), the AI answers so they aren't ignored, and you get a notification.

## What is the summary I see after Take over? | lead.view

After you press **Take over**, the AI writes one line about the chat: what the customer wants, where they are, what they asked. It saves you reading the whole chat. If someone else took over, press **Summarise chat** to get it. It only uses what is in the chat, so check the details before you quote a price.

## What does the ✨ button in a WhatsApp chat do? | lead.update

It writes a suggested reply into the box. Check it, change it if needed, and press Send. Nothing is sent by itself.

# calls | Phone calls (IVR)

## Where do phone-call leads go? | ivr.desk.manage, ivr.desk.work, lead.view

Calls to the brand numbers become leads on the **IVR desk**. The desk team works them and hands them over; then they show in Leads like any other lead. A customer who calls again after a closed lead goes straight to the person who had it.

## Where are missed calls? | ivr.desk.manage, ivr.desk.work

On the **IVR desk**, in the missed calls list, so they can be called back.

# visits | Field visits

## How do I check in at a shop? | visit.field

Open **My day**, start your day, then check in at the shop: take a live photo (your location is recorded), write your feedback, and check out. You can have one open visit at a time.

## The shop I'm at isn't in the list. What do I do? | visit.field

Press **Add a shop** in My day. It is added where you are standing.

## What does "Not on map" mean for a dealer? | visit.field, visit.view, visit.manage

The shop has no map location yet. Its location is saved the first time someone checks in there.

# tickets | Tickets and customers

## How do I log a complaint? | service.work, service.manage

Open **Tickets** and press **New ticket**. Fill in who it is from, the phone, the product and the nature of the complaint.

## Why can't I see a customer's phone number? | customer.view, customer.manage, service.work, service.manage

Contact details are only shown to roles that are allowed to see them. Ask your manager if you need them for your work.

# account | Your account

## How do I change my password? |

Click your name at the top right, then **Change password**. You can also sign in with a 6-digit code sent to your email ("Sign in with an email code" on the sign-in page).

## How do I add or change my profile photo? |

Click your name at the top right to open your account, then press **Add photo** (or click your picture). Choose a picture, check the preview and press **Save photo**. The middle square of the picture is used, so a picture with your face in the middle works best. **Change photo** picks a new one and **Remove** goes back to your initials. Everyone sees your photo next to your name.

## How do I switch to dark mode? |

Click your name at the top right and choose a theme under **Appearance**.

## I think someone else used my account. What should I do? |

Click your name at the top right and press **Sign out of all devices**, then change your password. Tell your manager.

## Where do I see my own numbers? | lead.view

Click your name at the top right and open **My performance**.

# orbi | Orbi and Messages

## What is Orbi? |

The round button at the bottom right of every page. Ask it about your leads (counts, lists and charts), find colleagues, get help with the CRM, or have it write a message to a colleague. It only sees what you can see, and it never sends anything by itself.

## How do I talk to Orbi with "Hey Orbi"? | ai.manage

Click your name at the top right, and under **Orbi** switch on **Hey Orbi**. Allow the microphone when the browser asks. Then, with the CRM on screen, say “Hey Orbi” and your question, for example “Hey Orbi, show my leads for today”. It works in Chrome, Edge and Safari. Switch it off in the same place.

## How do I message a colleague? |

Open **Messages** in the top bar and start a chat, or a group of 3 to 100 people. You can send photos and PDFs, react, reply and pin messages.

# help | Getting help

## How do I send a suggestion or report a problem? |

On this page, press **Send feedback**. Choose Suggestion, Improvement, Problem or Other, describe it, and add a screenshot if it helps. The developer gets it straight away, and you can follow it under **My feedback**.

## The help bot can't answer my question. Who do I ask? |

Press **Message the developer** on this page. It opens a chat with the developer in Messages. Under the bot's answer you can also press **Send this question to the developer**, so the answer can be added here for everyone.

## How do I see the tour again? |

On this page, press **Take the tour**. It shows the main parts of the CRM for your role, one tip at a time.

## Where do I see what changed in the CRM? |

**What's new** on this page lists recent changes. When there is something new, Help in the left menu shows "new".
