# Conversations with Sous

Sous can talk a decision through with the person, area by area, the way a good
consultant would: read the records first, ask what only the person knows, look
for better options, lay them out honestly, do the legwork up to a draft, and
check back later. It works fully with no AI; the AI may only re-word a turn.

Code: `lib/ai/converse.js` (the engine), `lib/ai/consult/contract.js` (the
contract and its validator), `lib/ai/consult/index.js` (the registry),
`lib/ai/consult/purchasing.js` (the reference consultant),
`lib/data/purchasing-scan.js` (its scan), and one consultant per area:
`inventory.js`, `labor.js`, `menu.js`, `controls.js`, `channels.js`,
`throughput.js`, `kitchen.js` and `general.js` (the whole restaurant: it
triages and hands off). Server: `server/ai/sous.ts` (`talkSous`,
`loadTalkFor`, the nightly follow-up in `runSous`), `app/api/sous/converse`.
Tests: `tests/converse.test.js`, `tests/converse.test.ts` (server, PGlite),
`tests/consult-*.test.js` (one per area, and `consult-route.test.js` for which
area a message goes to), `tests/purchasing-scan.test.js`.

## The areas

| Area id | Page | Topic | Opener (offered on its page agent) |
|---|---|---|---|
| `purchasing` | purchasing | purchasing | How can I save on supplier prices? |
| `inventory` | inventory | stock | How do we stop losing product? |
| `labor` | labour | labor | How can I save on labor? |
| `menu` | menu | menu | Should I raise any menu prices? |
| `controls` | controls | comps | Are comps and discounts costing me too much? |
| `channels` | channels | delivery | Can I make delivery pay better? |
| `throughput` | throughput | seats | How do I turn tables faster? |
| `kitchen` | kitchen | kitchen | How do I speed up the kitchen? |
| `restaurant` | today | plan | Where should I start? |

The registry order breaks ties (specific areas first, the triage last). A
reply that is one of the open question's quick answers stays in the
conversation whatever words it shares with another area. `general` is not an
area: it is the one-off answer (`agentAnswer`) for a question no consultant
takes.

## The stages

| Stage | What Sous does | What the person does |
|---|---|---|
| `diagnose` | Leads with the finding that matters most, with its stake and claim | Reads one or two sentences |
| `ask` | One question at a time, 2 to 4 quick answers, the reason behind "Why?" | Taps, or types in their own words |
| `options` | Every choice with its downside, effort, risk, proof, stake; the one it would pick and why | Picks one ("the first one", "your pick", or a tap) |
| `plan` | The act ready to go: a draft, an approval sheet or a screen, and how we will know | Sends or approves it themselves, says "I did it" |
| `follow` | Reads the data again: worked, waiting, worse, or a quote came in | Asks "Did it work?" |
| `done` | It worked; a new message in the area starts again | |

Any time: "why?" explains the last turn, "what else?" gives the next finding,
"start over" resets, "remember that ..." goes to the notebook (`asNote`), a
question the conversation cannot take is answered by `agentAnswer` (nothing
regresses) with the open question kept on screen, and a message that clearly
belongs to another area moves there. The area it leaves is paused (`parked`
in the thread, up to `PARKED_MAX`); "back to suppliers" or "where were we?"
picks it up at its open step: "Back to supplier prices. You told me: ...". A
leading "ok" or "so" never pins a change of subject to the current area.

Like a consultant across the table:

- each answer is heard back ("Got it: we have no price contract with Bay Fish
  Co."), or in the consultant's own words (`question.ack(answerId, text)`);
- a shrug ("idk", "kinda") is read as "not sure" and said so; "what do you
  mean" names the answers to pick from (`question.example` when given);
- "what should I do?" skips the remaining questions and gives the pick;
- pushback on a choice or the plan ("that won't work, the line is slammed")
  sets that choice aside for the thread (`aside`), keeps the reason as
  something the person told Sous, and offers the next pick. The reason is
  offered for the notebook (`turn.suggestNote`, one tap), never written by
  Sous. An option may list its own objection words (`objects`);
- "none of those, we tried that" asks which one, and sets it aside;
- "which one makes me the most money?" compares the choices on their own
  stakes and claims (never adds them up); "yes" then takes that one;
- a pick by position is a whole-message pick only ("2", "the second one"),
  never "a second cook"; "yes, but ..." is never agreement;
- only a plain "I sent it" (or the tap) marks a plan done; "not done yet" or
  "I haven't sent it" never does. An option may give its own plan line
  (`planSay`), and a follow-up its own wait (`later`) and next step (`next`);
- no sentence is said twice in a row, and "Check now" is never offered right
  after a check;
- another restaurant's prices are never guessed.

## The contract (summary; the full shape is commented in `contract.js`)

```
{ area, page, topics, name,
  matches(message) -> 0..1,
  facts?(d, ctx) -> Fact[],                       // the records its figures come from
  diagnose(d, ctx) -> { findings, lead, clear, needs },
  questions(d, ctx, slots) -> Question[],         // ordered; skipIf when data answers
  options(d, ctx, slots) -> Option[],             // title, say, tradeoff, stake?, effort, risk, act, proves, testable, chosen?
  recommend(options, slots, d?, ctx?) -> { id, why },
  followUp(d, ctx, slots, chosen) -> { say, detail?, stake?, act?, check, reopen? } }
```

## The rules

- **Figures.** Every figure in `say`, `detail`, a title, a tradeoff or a proof
  is in the facts (`ctx.facts` plus the consultant's own `facts()`) or carried
  by a `stake` on the same finding or option. Each stake has a claim the repo
  uses (`est`, `mod`, `cau`, `book`, `obs`, `sim`). The engine drops any text
  that breaks this before the person sees it. A quote or price sheet the
  person adds is Estimated until an invoice shows it. There is no live price
  feed, and none is faked.
- **Acts.** An option ends in `{kind:'email',to,subject,body}` (a draft the
  person sends), `{kind:'approve',id}`, `{kind:'go',page}` or
  `{kind:'check',page,id}`, or `null`. Sous never sends, approves or changes
  anything. A "never email" note in the notebook turns an email into a screen.
- **Questions.** Only what the data cannot answer and what would change the
  advice. At most 3 per conversation (`QUESTIONS_MAX`), fewer when the data
  (`skipIf`) or the notebook (`note()` wording) already answers. Each has a
  `why`. A typed answer is matched to a quick answer (the answer whose words
  cover most of the reply wins; a word right after a negation, "we don't have
  a contract", does not count), and extra words are kept as
  `slots['<id>:text']` ("yes, Pacific Seafood").
- **Voice.** `say` is one or two short spoken sentences (at most 24 words
  each), plain words, US spelling, no em-dashes. The detail sits behind
  "Show me why".
- **Memory.** A thread is plain JSON under `THREAD_MAX`. A question marked
  `lasting` returns `turn.remember` when the person tapped the answer or said
  it plainly: the server saves it with `addNote()` under `sous.notes` (the
  browser preview does the same through `useSaved('sous.notes')`). An answer
  the model read from typed words (`read: 'ai'`), a shrug or a refusal never
  becomes a note. Keep threads on the server: a thread sent by a browser must
  never be trusted for figures.
- **Roles.** A role that cannot approve (`can(role, 'staffing.approve')`) is
  never led to an approval sheet: `actForRole()` turns the act into the screen,
  marked `forManager`, and the plan says a manager approves it.
- **Private drafts.** An email act may carry `private: true` (talking points
  about a person). Show it to the person who asked only; never log its body.

## On the server

`POST /api/sous/converse` with `{ roomId, page?, text? | answer? | pick? |
quote? | reset? | resume? }` runs one turn for the signed-in person
(`talkSous`). `resume: true` re-shows the open step, worked out with
everything saved (the quotes too), and saves and logs nothing:

1. The room and everything Sous reads come from the same `context()` as an
   answer (facts, moves, notes, signals, calls, tasks, the day loop), plus the
   room's saved `fences`, `approvals`, `kitchen.trials`, `throughput.floor`
   and `throughput.waits`, and the viewer's real role. The room is the one
   that role is given (`loadDataset` with the role): for a floor manager or an
   accountant it holds no person's rows, so the labor consultant never makes
   the overtime call about one person for them, and the saved decisions come
   without one-person calls.
2. The thread is read from the person's saved `sous.thread` (person scope, a
   map of room id to `{ thread, quotes?, at }`, at most `TALK_ROOMS` rooms,
   each thread under `THREAD_MAX`). It is never taken from the request, since
   what the person told Sous feeds the figure check. `writers: []` refuses the
   key on `/api/actions`: only this path writes it.
3. `converse()` makes the built-in turn. It is always complete.
4. With `ANTHROPIC_API_KEY` set and the group's `ask` allowance left (audited
   as `sous.talk`, counted in `AI_DAILY.ask`):
   - a typed reply the built-in matcher cannot place (`needsReading`) may be
     read by the model as one of the offered quick answers (a JSON enum of
     their ids plus `other`); `validClass()` keeps only an offered id. The
     plan's "I did it" is never offered to the model (`openQuestion()` is null
     there), and a model-read answer never writes the notebook;
   - the turn is re-worded from `aiBrief()` only (the structured turn, the
     records for its area, what the person told Sous, the notebook). The rules
     (`REWORD_RULES`) hold no digits. `aiReword()` keeps a field only when
     every figure is in the room's own records, the turn's stakes or the
     built-in turn's own words (`numbersOk`), a figure that is not in the
     built-in turn is in a record the reply cited by id (`used` in
     `REWORD_SCHEMA`, checked by `figuresSourced()` in `contract.js`: a true
     figure from a record it did not cite is thrown away), every name is too (`namesOk`;
     what the person typed or pasted is never a source), it promises nothing,
     a recommendation is still named, and the options, acts and quick answers
     are unchanged. Cached by hash in the person's own `sous.thread` entry
     (`reword`), never in the group's snapshots.
5. Lasting things the person said (`turn.remember` from a `lasting` question,
   `turn.note` from "remember that ...") go to the room notebook `sous.notes`
   through `saveAction`, as that person. `saved.note` says so.
6. A pick is logged the way an acted move is (`talkLog`): a `sous.learn`
   entry, an `opened` tap in `brain.signals` (`tapFor`, the same rule as the
   Pass, on the room's own day) and a call in `sous.calls`. Saying it is done
   is an `approved` tap only when the act was a draft to send; an approval
   sheet is `approved` from the sheet's own confirm, never from chat. A picked
   email is saved to the person's drafts once, here (`draftSaved`).
7. The audit row `sous.turn` keeps the area, stage and engine, never the text.
8. `sous.thread` is one row per person, updated in place, checked against its
   `maxBytes` (the real worst case) before it is written. Each room's entry
   is saved with what the person's role was given of the room's people then
   (`given`: people, schedule or none). A role given less since does not read
   the thread or its re-wording back (`talkHeld` in `lib/data/people.js`), in
   the GET, in `/api/state`, in the next turn or in the nightly follow-up;
   the stored thread is left as it is until their next turn starts a new one.
   A choice is logged to the casebook (`sous.calls`) only for a role that may
   write that key, and onto the stored log, never a copy read by role.

`GET /api/sous/converse?room=` returns `{ roomId, thread, last, open, quotes }`
to resume the conversation when the Pass opens. `open` is `talkFact()`: "You
and I are working on supplier prices. Next step: ...", also added to the
person's own facts (`personal` in `context()`) so their Pass and page agents
see it; never to the facts a cached, shared brief is written from.

The nightly `sous` job reads every person's threads in the follow stage and,
for a real group only, notifies that person (`notify`, kind `sous.talk`,
deduped per thread and result) when `talkFollowUp()` has news: it worked, it
got worse, or something reopened the choices. Sample groups are skipped, so a
sample guest is never emailed.

## Supplier quotes

A quote or price sheet is pasted or dropped in the conversation
(`quote: { vendor?, text? }`, or `rows` a screen read from a file with
`lib/data/sniff.js`). `quoteRowsFrom()` finds the item and price columns by the
invoice columns' own names; nothing is guessed. At most two quotes per room,
`QUOTE_KEEP` rows each, are kept with the person's conversation (`sous.thread`)
and passed to the consultant as `ctx.quotes`. They are never written into the
invoices input, so no invoice figure, pinned figure or verified rate moves.
`compareQuote()` matches each line to exactly one invoice item; its figures are
Estimated. A line with no unit is read in the invoice's unit only when its
price is within `UNITLESS_BAND` of what you pay (and says so); otherwise it is
listed as `no-unit`, with no figure. A saving worked out from two invoice
prices or two pack sizes is a what-if, so it is Estimated too. A quote added after the choices sends the conversation back to them
with the quote in (`{ quote: true }` to `converse()`).

## How to add a consultant for an area (purchasing as the worked example)

1. Read the area's data in `lib/data/model.js` and its line check in `lib/ai/playbook.js`.
2. If the area needs a scan, write it pure in `lib/data/<area>-scan.js` (see `purchasing-scan.js`: `creep`, `compareQuote`), reusing the model's figures.
3. Turn the scan into facts (`scanFacts`): every figure you will say must be in one.
4. Create `lib/ai/consult/<area>.js` exporting `{ area, page, topics, name, ... }`.
5. `diagnose`: findings from the records, the heaviest stake first; `needs` for what is missing (purchasing: "A price list or quote from a second supplier").
6. `questions`: what only the person knows (purchasing: contract, relationship, a second supplier, pack or brand), each with 2 to 4 answers, `why`, `skipIf`, and `note()` for lasting ones.
7. `options`: verb-first titles, an honest `tradeoff`, `effort` from `EFFORT`, `risk` with a reason, the `act`, `proves`, `testable`, and `chosen` (what follow-up compares).
8. `recommend` and `followUp` (purchasing: the next invoice shows the price: `worked`, `waiting`, `worse`).
9. Add it to `CONSULTANTS` in `lib/ai/consult/index.js`: one import, one entry.
10. Add `tests/consult-<area>.test.js`: `validateConsultant(c, d, { facts })` on every room, plus one scripted conversation through `converse()`.
