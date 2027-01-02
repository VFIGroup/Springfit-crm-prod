# AI calls (Bolna)

A Bolna voice agent does two things, each switched per brand, all off until someone turns them on:

- **Answers incoming calls.** MyOperator forwards the brand's calls to its Bolna number: when staff
  don't answer, or all calls.
- **Calls new enquiries** nobody has called yet (Meta, Google, website).

What the customer said (summary, answers, transcript, recording) goes on the lead, and staff take it
from there. The AI never changes a status, quotes a price or closes a lead.

## What staff see

- **Lead → Calls**: the call with "Answered by the AI" or "Called by the AI", the summary, the answers,
  **What was said** and the recording. A call the AI answered is in MyOperator and in Bolna; it shows once.
- **Use this result** opens Change status with the remarks written (Follow up chosen if they want a
  call back). Staff choose the status and date. It is not Log call: nobody on the staff called, so it
  doesn't count towards the 6 calls, and the lead stays "to call back" until someone really calls.
- **Missed IVR** and the **IVR desk**: a new caller the AI answered waits there as "AI answered, call
  back" until someone picks them up. The AI never owns a lead.
- The owner is notified when a customer wants a call back, or the AI spoke to their new enquiry.
- Numbers of 8 digits or more said on the call are hidden, because staff see phone numbers masked.

**AI calls** (left menu; permission `ai_call.manage`, built in: Super Admin and Developer only): both
switches per brand, what MyOperator really did with the calls, wallet, limits, the calls, **Not
matched**, **Would call** (trial run) and **Stop all calls by the AI**. The same people get an
**AI call** button on a lead once calling is live.

## The incoming switch does not forward calls

MyOperator does, and it has no documented way for the CRM to change that. Saving the switch records
what is meant to happen and shows the steps: set the brand's Staff or AI call flow as primary in
MyOperator. The line under the switch is counted from the calls that arrived, so it shows the truth.
Results are saved whatever the switch says, so no caller is lost.

## Matching a call to its customer

MyOperator reports the customer's number for every call; Bolna may see theirs or only ours.
`ai-call.results.js`, either side can report first:

1. Bolna has the customer's number: by number, and time.
2. Otherwise by brand and time: after 3 minutes, and only if exactly one call fits both ways.
3. Otherwise it waits under **Not matched**. Someone listens and chooses. It is never guessed.

A known caller with no MyOperator call (the Bolna number dialled directly) is linked after 15 minutes.

## Who the AI may call

Checked in the query and again just before dialling (`ai-call.engine.js`):

- open, Fresh, from Meta, Google or the website, received after the brand was switched on;
- 30 minutes old or more, and **never more than 7 days** (TRAI, fixed in code);
- not called by staff (Log call, MyOperator, the CRM), not History, Hotel, IVR or WhatsApp;
- not on any do-not-contact list, and never said "don't call me" to the AI (all brands);
- 10:00 to 19:00 India time, at most 2 tries 3 hours apart, 2 calls at once, within the calls per day
  and minutes per month set on the page.

**AI call** on a lead skips only the 30 minutes and "staff already called".

A brand can be switched on only if the CRM sees its staff calls (`MYOPERATOR_CALL_ACCOUNTS`).
Otherwise the AI would ring people staff already spoke to.

A call request is sent once and never retried: Bolna documents no protection against duplicates. If
the answer is lost, the call is looked up in Bolna's list; after 20 minutes without it, it has failed.
While the AI is calling a customer, Call in the CRM is refused.

**TRAI** (press release 119/2026): calls placed by software must be declared to the telecom operator
first, with their numbers. Don't set `BOLNA_MODE=live` before that is confirmed in writing.

## Setup

1. **Bolna**: one Indian number and one incoming agent per brand (a second agent for outgoing calls).
   In each agent:
   - switch the **call summary** on;
   - add the questions to extract. These names are acted on (case and spaces don't matter):

     | Name | Used for |
     | --- | --- |
     | `Customer name`, `City` | Fill in an unnamed caller's name and an empty city |
     | `Call back` (Yes / No) | Notifies the owner, tags the list |
     | `Do not call` (Yes / No) | Stops AI calls to that number |

     Any other question (Product, Reason, Interested…) is shown as it is.
   - **Webhook**: `https://<crm>/api/v1/webhooks/bolna`, with the header `x-crm-key` = `BOLNA_WEBHOOK_KEY`.
   - Don't choose GPT-4.1 mini: it stopped working on 31 December 2026.
2. **Server** `backend/.env` (never on a computer: a dev server uses the live database, and its worker
   would run too):

   ```
   BOLNA_API_KEY=
   BOLNA_WEBHOOK_KEY=
   BOLNA_AGENTS=durfi=<incoming agent id>|+91...|<outgoing agent id, optional>
   BOLNA_MODE=off
   ```

   `BOLNA_MODE` is for calls the AI **places**: `off`, `dry_run` (lists who it would call) or `live`.
3. **MyOperator**: add the Bolna number as a user named `AI – Durfi`, and make the call flows. The CRM
   knows the AI by that number or name and never links it to a person.

**Switch off:** incoming, make the Staff flow primary in MyOperator. Outgoing, **Stop all calls by the
AI** (also cancels calls still queued at Bolna), or `BOLNA_MODE=off` and a restart.

## Webhook and worker

Bolna doesn't sign webhooks. We require our header, take only the call's id, and read the call from
Bolna with our key. Repeats change nothing. Every 30 seconds (one server at a time) a worker places due
calls, checks calls without a result, matches waiting ones, and looks at the wallet. The system
monitor warns about a wallet under $5, Bolna not answering, 3 failures in a day, and unmatched calls.

## Data

`AiCall` is separate from `OutboundCall` and `IvrCall`: an outgoing MyOperator summary is matched to any
call still "dialing" on the lead, and would mix the two up. Summary, answers, recording link and
transcript are encrypted; transcripts are deleted after 180 days. Recordings stay at Bolna and play
through the CRM. Bolna is sent the phone number, name, brand, product and city, nothing else.

## Code and tests

`backend/src/modules/ai-call/`, `integration/bolna/`, and the edits in `modules/ivr/`.
`frontend/src/pages/ai-calls/`, `pages/ivr/AiCallDetails.jsx`, `pages/leads/AiCallButton.jsx`.
`backend/tests/ai-call-incoming.test.js`, `ai-call-outgoing.test.js`, with `fake-bolna.js`: nothing is
really called.

Not yet confirmed on a real call: which number Bolna sees on a forwarded call, and whether our
reference (`crm_ref`) comes back in the result.

## Changes

- **2027-01-02**: First version, switched off.
