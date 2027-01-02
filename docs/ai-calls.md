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

Only a phone number proves who called. A call is linked by itself (`ai-call.results.js`) when:

1. the number Bolna saw belongs to a customer of that brand; or
2. the caller gave a call-back number, and MyOperator says that number was on the phone at that moment.

Everything else waits under **AI calls → Not matched**, even if exactly one call fits the time: no
number, a number nobody has, a second number two people share, two calls at once. The page suggests the
calls that fit, and a person decides. The caller isn't lost meanwhile: MyOperator's own record puts
them in Missed IVR or "to call back"; only the AI's notes wait.

Either side can report first; the worker tries again for a day. A known customer who rang the Bolna
number directly is linked after 15 minutes. If MyOperator doesn't say who answered (how it reports a
fallback to a virtual user isn't documented), the match marks the call as answered by the AI.

## "Don't call me again"

When a customer tells the AI not to call (the `Do Not Call` question, either agent), no AI call to
them may follow, for any brand:

- **Saved first.** The number goes into `AiCallOptOut` as soon as Bolna reports the answer, before the
  call is stored or matched, even if the call isn't over or the customer isn't a lead yet. Bolna
  finishes its answers 2 to 3 minutes after the call; until the result is in, that person isn't called.
- **Calls waiting at Bolna** for that number are taken out of its queue. One already ringing can't be.
- **Checked just before every AI call**, by hand too, against all numbers we have for the person.
- **Only a clear no counts as no.** Anything unclear blocks the number.
- **No answer at all** (the question is missing, or Bolna's extraction failed): the AI doesn't call
  that person again, and the system monitor warns.
- **Nobody knows who asked** (no number, not matched): the AI calls none of the people it could have
  been until someone decides under Not matched. If MyOperator has no call that fits and they left no
  number, nobody can be blocked; the monitor keeps warning.

The owner is told, and the call shows **Asked not to be called**. It stops AI calls only: staff can
still call, WhatsApp is separate, and there is no button to undo it.

## Who the AI may call

Checked in the query and again just before dialling (`ai-call.engine.js`):

- open, Fresh, from Meta, Google or the website, received after the brand was switched on;
- 30 minutes old or more, and **never more than 7 days** (TRAI, fixed in code);
- not called by staff (Log call, MyOperator, the CRM), not History, Hotel, IVR or WhatsApp;
- not on any do-not-contact list, never said "don't call me" to the AI (above), and not on the phone
  with it now;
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

1. **Bolna**: one Indian number per brand and two agents, one for incoming and one for outgoing calls.
   Connect the number to the incoming agent. In **both** agents:
   - switch the **call summary** on;
   - add the questions to extract. These names are acted on (case, spaces and hyphens don't matter):

     | Name | Used for |
     | --- | --- |
     | `Customer Name`, `City` | Fill in an unnamed caller's name and an empty city |
     | `Follow-up Required` or `Call back` (yes / no) | Notifies the owner, tags the list |
     | `Callback Phone Number` | Matching (above). Shown masked, and only if it isn't the lead's own number. Never saved as the lead's number: it may be misheard |
     | `Conversation Summary` | The summary, if Bolna's own is empty |
     | `Do Not Call` (yes / no) | Required. Stops AI calls to them for good (above) |

     The rest (`Product Interest`, `Budget`, `Preferred Callback Time`, `Enquiry Type`,
     `Purchase Intent`, `Customer Sentiment`) is shown as it is, and so is any other question. "NA"
     counts as no answer.
   - **Webhook** (Extractions tab): `https://<crm>/api/v1/webhooks/bolna`, **Add headers** on, header
     `x-crm-key` = `BOLNA_WEBHOOK_KEY`, all statuses.
   - Don't choose GPT-4.1 mini, for the extractions either: it stopped working on 31 December 2026.
2. **Server** `backend/.env` (never on a computer: a dev server uses the live database, and its worker
   would run too):

   ```
   BOLNA_API_KEY=
   BOLNA_WEBHOOK_KEY=
   BOLNA_AGENTS=durfi=<incoming agent id>|+91...|<outgoing agent id>
   BOLNA_MODE=off
   ```

   Before the number is bought, leave it empty (`<id>||<id>`): results are read, but neither switch
   can be turned on. An agent id can be used only once.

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
`backend/tests/ai-call-*.test.js`, with `fake-bolna.js`: nothing is really called.

Not yet confirmed on a real call: which number Bolna sees on a forwarded call, and whether our
reference (`crm_ref`) comes back in the result.

## Changes

- **2027-01-02**: First version, switched off.
- **2027-01-02**: Both agents and all twelve questions. "Do Not Call" counts from the moment Bolna
  reports it, for callers nobody could match too. One AI call per person at a time, across brands. The
  agents can be connected before the number is bought.
