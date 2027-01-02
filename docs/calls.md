# Calls: calling customers from the CRM (MyOperator click to call)

Staff press **Call** on a lead. MyOperator rings **their own phone first**. When they pick up, it
dials the customer, who sees the **brand's number**. The browser never gets the customer's number, so
no reveal is needed and the reveal limit isn't used. When the call ends, MyOperator's call summary
fills in the result, talk time and recording on the lead, and the caller's **Log call** window opens
with the outcome filled in.

We keep MyOperator. Calls **into** the brand numbers (the IVR desk) are unchanged. See the IVR
desk code (`backend/src/modules/ivr/`) and `docs/leads.md`.

## What staff see

- **Lead details**: a **Call** button next to the phone number. While a call is on, it reads
  "Calling…". **Call from my phone** (the phone's own dialler) is still there as a fallback, once
  the number is shown with the eye button.
- **Call is always one tap**, for everyone. Nobody has to show the number first. Where calling from
  the CRM isn't set up (the brand, or the person has no MyOperator user for it), Call fetches the number and opens
  the phone's dialler at once; the number also shows for 30 seconds, for people at a computer. This
  is logged and counts towards the daily limit of numbers, like the eye button.
- **Leads table**: a small phone button before the number does the same.
- **Call bar** at the bottom of every page: "Calling Asha… Your phone rings first", then how it went
  ("Answered · Talk time 1m 04s") with **Log call**. It can be hidden; the call goes on.
- **Log call** opens by itself on the lead when the call ends (if the lead is on screen; otherwise
  the bar's Log call button opens the lead). The outcome is filled in: Answered → Connected,
  Not answered, Busy. Staff add the remark and any status change as before, so the call count and
  the "6 calls → Junk" rule work as they always did. Calls where our side didn't pick up, or that
  didn't connect, fill in nothing.
- **Calls** on the lead lists calls in (IVR) and out together, newest first: "Call in · Answered",
  "Call out · Not answered", who called, from the CRM or the MyOperator app, talk time, and ▶ the
  recording.

**Off until a brand is set up** (`MYOPERATOR_CALL_ACCOUNTS`, below): no Call button, and MyOperator's
summaries of outgoing calls for that brand are ignored, as before.

The Call button shows only when the lead's brand is set up (below), the person can update leads, and
they are **linked to a MyOperator user of that brand's account** (IVR desk → Agents). Someone linked
only in another brand's account would be refused by MyOperator, so, like everyone else, they call
from their own phone, also in one tap.

## How it works

1. `POST /leads/:id/call` (`lead.update`, lead in scope) → `placeCall()` in
   `backend/src/modules/ivr/ivr-dial.js`.
2. It finds the person's MyOperator agent (`IvrAgent.user`), picks the brand's account the agent is
   in (`IvrAgent.companyIds`, learned from incoming-call webhooks; else the brand's first account),
   decrypts the number and sends MyOperator's OBD API:

   ```
   POST https://obd-api.myoperator.co/obd-api-v1
   x-api-key: <Calling API key>     secret-key: <secret key>
   { company_id, secret_token, type: "1", user_id: <agent uuid>, number: "+91…",
     public_ivr_id: <Peer to Peer campaign id>, reference_id: <our uuid> }
   ```

   **Never retried**: a lost answer can still mean the phone is ringing. A timeout or a 5xx is
   reported as "If your phone rings, pick up; if not, try again in a minute".
3. An `OutboundCall` is stored (`status: dialing`, `placedBy`, `reference`) and the call is in the
   activity log ("Called a customer from the CRM", `lead.call`).
4. The caller's screen checks `GET /leads/:id/call/:callId` every 4 seconds until it ends. A call
   with no result after 15 minutes counts as "Didn't connect".
5. For a brand that is set up, MyOperator's `call.summary` webhook for an **outgoing** call
   (`direction: outgoing`, or category `obd`) goes to `recordOutgoingCall()` instead of the lead queue. It **never makes a lead**:
   1. our `reference_id` came back → that call;
   2. else a call we placed to this number (same person) within ±15 minutes;
   3. else, for calls made **from the MyOperator app**, a new `OutboundCall` (`via: myoperator_app`)
      on the customer's lead for that brand, if there is one. Automated campaign calls (`obd`) that
      weren't ours are left out.

   It fills in the result (`answered`, `not_answered`, `busy`, `agent_missed`), end time, talk time
   and recording. A redelivered summary is a no-op (MyOperator's call id, unique).

### Limits

- One call at a time per person (a "dialing" call blocks the next for 3 minutes).
- 60 calls an hour per person.

### Why a separate collection

Outgoing calls are in `OutboundCall`, not `IvrCall`, so the IVR desk's numbers, the Missed IVR lists,
`lastIvrCall` / `ivrCallCount` on leads, agent counts and the backfill are untouched.
`listCalls()` merges both for the lead's Calls list; recordings play through the same
`/leads/:id/ivr-calls/:callId/recording` route (`streamCallRecording` looks in both). Merging two
leads moves their outgoing calls too.

## Setup (per MyOperator account)

The recordings token we already have is not enough to place calls. In the MyOperator panel:

1. **Company ID**, **Calling API key** (`x-api-key`) and **secret key**: APIs & Webhook → Developer
   API → Calling APIs → Endpoint details. The plan must include API access.
2. **A "Peer to Peer" outgoing campaign** with **Dial first: Agent**. Its ID is the `public_ivr_id`.
3. **Click-to-Call** switched on (Call → Outgoing → Click-to-Call).
4. **Webhooks v2**: send Call Summary for **outgoing** calls too, to the same CRM URL and
   `x-crm-key` as incoming.
5. Every caller is a **MyOperator user**, linked to their CRM person on the IVR desk (Agents).

Server setting (in `.env` on the server, never committed), one entry per account, comma-separated:

```
MYOPERATOR_CALL_ACCOUNTS=springfit=<company id>|<Calling API key>|<secret key>|<public IVR id>, serta=…
MYOPERATOR_OBD_URL=https://obd-api.myoperator.co/obd-api-v1   # default; only change for testing
```

For a brand without an entry, Call opens the phone's dialler. Restart the backend after changing it.

### Switching it on for staff

When the first brand works: add a note to `backend/src/modules/help/whats-new.md` and a Help FAQ
("How do I call a customer?"; the live FAQs are edited in Developer → Help content).

### First live check

After setting up one account: one test call to our own number, then check the server log for
`MyOperator click to call` (the OBD answer's field names) and `MyOperator outgoing call fields` (the
webhook's field names, first 20 only; never numbers). Confirm that `reference_id` comes back and that
`user_id` takes the agent's uuid; adjust `referenceIn()` / `dial()` if MyOperator names them
differently.

## API

| Method | Path | Who | What |
| --- | --- | --- | --- |
| GET | `/leads/calling` | lead.view | `{ brands, linked, callable }`: brands set up for calling, whether this person has a MyOperator user, and the brands they can call for |
| POST | `/leads/:id/call` | lead.update | Place the call. 201 `{ call, unconfirmed }`. 409 `CALLING_NOT_SET_UP`, `NOT_A_CALLER`, `CALL_IN_PROGRESS`; 429 over the hourly limit; 422 `CALL_REFUSED` (MyOperator's reason) |
| GET | `/leads/:id/call/:callId` | lead.view | One placed call: `status`, `ended`, `duration`, `hasRecording` |
| GET | `/leads/:id/ivr-calls` | lead.view | Calls in and out, each with `direction` |

The lead details also carry `outgoingCallCount`.

## Code

- `backend/src/modules/ivr/ivr-dial.js`: `placeCall`, `getCall`, `callingStatus`, `listOutboundCalls`,
  `recordOutgoingCall`.
- `backend/src/modules/ivr/outbound-call.model.js`: `OutboundCall`.
- `backend/src/modules/integration/myoperator/myoperator.service.js`: outgoing summaries go to
  `recordOutgoingCall`.
- `backend/src/config/env.js`: `MYOPERATOR_CALL_ACCOUNTS`, `MYOPERATOR_OBD_URL`.
- `frontend/src/pages/leads/PhoneReveal.jsx`: the Call buttons.
- `frontend/src/components/calls/`: `CallBar` and `callStore` (the call on now, and the Log call
  request that `LeadProgress` picks up).
- `frontend/src/pages/ivr/IvrCallHistory.jsx`: calls in and out.

## Tests

`backend/tests/ivr-dial.test.js` (MyOperator faked): the exact OBD request, picking the account,
refusals (brand not set up, not linked, linked only in another brand, someone else's lead), one call at a time, MyOperator
refusing, the summary filling in the call (by reference and by number), redelivery, calls from the
MyOperator app, and no lead ever made from an outgoing call.

## Changes

- **2026-12-22**: First version. Call from the CRM through MyOperator (click to call), the call bar,
  Log call filled in when the call ends, outgoing calls (from the CRM or the MyOperator app) in the
  lead's Calls list with recordings. Waiting for the MyOperator setup (Calling API keys and a Peer to
  Peer campaign) before it can be switched on.
- **2027-01-02**: Merged into main, still off. Outgoing-call summaries are kept only for brands in
  `MYOPERATOR_CALL_ACCOUNTS` (before, calls from the MyOperator app would have been kept for every
  brand), and the IVR agents page mentions calling from the CRM only once a brand is set up.
- **2027-01-02**: Call no longer needs "Reveal number" first: one tap for everyone, in the same place,
  whichever way it calls. Showing a number is now a small eye button.
- **2027-01-02**: Whether Call goes through MyOperator is decided per brand: a person with a MyOperator
  user only in another brand's account gets their phone's dialler instead of a refused call.
- **2027-01-02**: Talk time is the time with the customer, without the ringing (none for busy or missed
  calls). A call from the MyOperator app the customer didn't pick up reads "Not answered" instead of our
  side not picking up.
- **2027-01-02**: Calls with the Bolna AI show in the lead's Calls list; Call is refused while the AI is
  calling that customer (`docs/ai-calls.md`).
