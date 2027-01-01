# Connect a company agent

## Let the agent on your own computer in

The owner needs no Business account and no mail set-up for this. It works the same
on a copy that runs on the owner's computer and on a hosted one.

1. The owner signs in and opens `/agents/keys` (**Settings > Your own agent**).
   On their own computer that is the private `RER_OPEN` link of `rer dev`, then
   for example `http://127.0.0.1:8787/agents/keys`. On a hosted copy `rer signin`
   prints a sign-in link without mail.
2. Name the agent, choose the least access it needs and make the key. Mango
   shows it once. **Each new key creates a different agent**, even if the name
   is the same. If rules apply to a particular agent, pause agents first.
   Check the new agent ID and set its rules before letting it work.
3. Choose one client below. Keep the page, clipboard, settings and backups
   private. Never paste a key into a chat, command line or shared file.
   If the connection page still puts a key in a Claude command, stop that
   key in Mango, update Mango and reload the page before making another.

**Claude Code.** Check that `claude mcp add-json --help` offers `-` for
standard input. Update the client first if necessary. In an interactive
Bash or zsh terminal with `stty`, run the entire **Claude Code** block.
Wait for **Paste key (hidden)**. Only then copy **Key** separately, paste
it at that prompt and press Enter. Nothing should appear as you paste.
Press Ctrl+C to cancel. If the prompt is missing, do not paste. If the key
appears, **Stop** it in Mango immediately. Claude Code stores the key in
plain text in your user settings, available across projects.

**Codex.** The whole Codex block contains the key. Add it only to your
private `~/.codex/config.toml`. Protect any copies of that file too.

Choose **I have saved it** to reload **Keys**. If the reply went missing or
you cancelled, reload and stop any unused key. Match the agent ID, maker,
access and creation time. Stop the previous key when changing over. A new
key leaves earlier keys active. Stop cannot recall work already under way.

Remove the old client entry separately. Match the installation address,
profile, scope and actual name to your records first. Mango shows a
suggested name. An older entry may be called `mango` or have a custom
name. For a confirmed Claude user entry run `claude mcp remove --scope user NAME`
with that name. For Codex remove only the matching server section.
Leave uncertain entries alone. Removing an entry never revokes access.

Check the rules before resuming. Start with `mango.setup.status` on the
intended connection. A local copy answers only on that computer while
Mango runs.

| Key | Scopes |
| --- | --- |
| Look only | `setup:read`, `reports:read`, `reports:eligibility`, `reports:comparison`, `campaigns:read`, `segments:read`, `forms:read`, `flows:read`, `subscribers:read`, `events:read`, `stops:read`. Every tool behind them only reads. |
| Look and work | Also `campaigns:write`, `settings:write`, `subscribers:write`, `preferences:write`, `stops:write`. |

For another MCP client, use the displayed address ending in `/mcp` and
its private bearer-token setting. Keep the authorization header out of
logs and process arguments.

A change needs an `idempotency_key` among its arguments. A write with a **Look only** key
answers HTTP 403 `insufficient_scope`: ask the owner for a **Look and work** key.
HTTP 401 means the key is wrong, stopped or past its end date.

The owner decides at `/agents`. Without any setting Mango asks before the first
sign-up mail and the first address change, and the owner can give a yes for one or for all
later ones, and [take a lasting yes back](#take-back-a-lasting-yes). Under **Agent policy** they can make every change wait. The answer
`approval_required` carries the link for the owner. After the yes, call again with the
same arguments and the same `idempotency_key` to get the result. **Pause agents** stops
every agent. **Stop** beside a key ends that key at once, and the others go on.

On a standalone Mango, **Look and work** can [prepare and apply a list](#import-an-audience).
The owner reviews each plan on Mango’s Import page. **Look only** cannot use these tools.
A key does not send, schedule, publish or start a flow, tag people or save segments. Those writes check a Business's decision. Without a
Business, prepare the draft and leave the step to the owner in Mango.

On a Mango connected to a Business, the owner makes keys and gives a yes only in a session
that shows who they are: opened from the Business, or signed in by a mailed link or an
identity provider. After `rer signin` or with the owner key they can read, and still stop a key.

## Connect through a Business

Pair Mango through your Business as the installation owner. Connect your agent
to `/mcp` on your Mango installation using its Business-issued credential, with
only the scopes of the tools it needs. Scheduling an issue requires a separate
`campaigns:send` or `campaigns:delegate` grant. A [welcome series](#manage-a-welcome-series)
requires its own flow scopes and owner limits. To write to customers because of
what they did, see [customer flows](#write-to-a-customer-because-of-an-event-or-a-date). Draft access alone cannot schedule mail.
The endpoint returns HTTP 401 and a
protected-resource metadata challenge until the client presents a valid
credential. Review grants, policy and the audit trail at `/agents` while signed
in as the owner. Ask the Business for first permission for each new kind
of work. Keep its access credential in memory. Mango accepts signed Business
access for at most 24 hours (`bearer_max_lifetime_seconds` in the
protected-resource metadata). A credential that lasts more than 15 minutes
also ends when the company adopts a newer policy. A request waiting for a
person [outlives the credential](#collect-an-approved-result). For a later call
request fresh access through `rer business call app.access` for the same
installation and needed scopes. Stop on denial or revocation. Never issue
your own grant, extend expiry or substitute an owner session.

## Move a company to Mango

Begin with [Start here](./moving-in.md#start-here) in the move-in guide, whichever product the company
comes from, then follow its section for that product, such as
[Mailchimp](./moving-in.md#move-from-mailchimp), [Kit](./moving-in.md#move-from-kit) (formerly
ConvertKit) or [beehiiv](./moving-in.md#move-from-beehiiv). It lists what to ask
the owner for, which steps are theirs, and when the old product can stop. You can [import the audience](#import-an-audience) with the owner’s answers about consent.
Afterwards check the counts with `mango.audiences.list`, preview groups with
`mango.segments.preview`, and read the old product's letters with `{"imported_only":true}` on
`mango.newsletter.report`. Its `source_figures` are the old product's own numbers. Add `search`
with words from its title or subject to find one letter. When exactly one matches, `body_html`
holds its message, which you can check, bring up to date and pass to `mango.issues.draft`.

## Import an audience

On standalone Mango, use the owner’s existing **Look and work** access. These tools
require subscriber read and write access and work only for that agent’s own imports.
On a Business installation the owner grants `data:import` separately. Sending files
also needs `subscribers:read`, because the counts show who is already on the list.
Agent policy and any approval it requires still apply.

1. **Plan.** Send every file of the export in one `mango.data.import_plan` call, each with its
   `name`, its `source` and its content. Mailchimp and Brevo give one file per status
   (`mailchimp-subscribed`, `mailchimp-unsubscribed` and so on). `kit`, `beehiiv`, `omnisend`,
   `customerio` and `activecampaign` read each person's status in the file.
   For [a shop’s own list](./importing-contacts.md#how-consent-is-kept) use `csv-subscribed`.
   Map `email`, `status`, `occurred_at`, `capture_method` and any `consent_text` and
   `consent_version`. A separate confirmation needs its own `confirmed_at` column.
   Nobody is written. You get counts, the rows Mango leaves out with the reason and row numbers,
   tags, how each column is read, and the owner's open questions. `stops_mail` appears when people who
   get mail now would stop getting it, though they did not opt out. Tell the owner before you apply.
   `status_unread` names a file in which Mango found nobody's status. Do not apply that plan: send
   the files again and name the status column under `columns`.
   `left_but_subscribed_there` appears when people who left are subscribed in these files. It counts
   `signed_up_again`, who came back through the old tool and wait for letters, `still_listed`, whom
   nobody took off there, and `leave_alone`, who must not be asked. Tell the owner. The import page
   names them once the import has started; you read no address. Mango keeps every opt-out and writes
   to none of them, and only the person can join again, on Mango's own sign-up page. The finished
   `import_apply` and `import_status` repeat the counts.
2. **Ask the owner.** Give them `owner_questions.answer_at` and the questions.
   The link opens these files and mappings. When `review_required` is true, wait for
   **Save answers for your agent** or **Allow this import**, even with zero questions. The owner
   answers there, signed in, once for each group. You cannot answer. **No**, **Not sure** and no answer
   all keep those people not subscribed. Where a file holds no sign-up time, one question asks
   when the export was made. Give the owner the date and the clock time in UTC. After the owner
   saved, the page shows the group as confirmed only once you have planned again.
   For a file from an old tool, **Consent version** and **Original consent text** may stay empty. An
   empty text makes the owner state that the old tool holds the wording. A plain `csv-subscribed` file needs both. Where people read different wordings, a
   paper list at a counter among them, the owner enters each one and where it was shown.
   People who never plainly asked for the mail, such as addresses typed in from business cards,
   go into one more file as `mailchimp-non-subscribed`, or `csv-non-subscribed` from any other tool,
   in the same call. That keeps them off the list although the subscribed file holds them too.
   Read the notes and tags of the export before you plan. Mango takes a tag such as `do-not-mail` as
   a tag and never as an opt-out. Put everybody who left only in a note or a tag into one more file
   as `csv-unsubscribed`, and those whose mail bounces as `csv-cleaned`.
   In a shop’s own list, Mango reads [columns such as `opt_out_date`](./importing-contacts.md#columns-in-your-own-list-that-say-stop)
   as a stop. Tell the owner about any other column that looks like one.
3. **Plan again** with `mango.data.import_plan`, the same `plan_id` and a fresh
   `idempotency_key`. Follow this step again if `answered_since` appears or apply
   returns `answers_changed`. Check `evidence` alongside the new counts. An
   `owner-attested` opt-in has no second event. Reader status calls this
   `owner_attested` and leaves `confirmed_at` empty.
4. **Apply.** Show the owner the new numbers first and wait for a yes. Call `mango.data.import_apply` with the `plan_id` until `done` is true, each time with
   a new `idempotency_key`. The first call prepares a long list and can answer with nobody written yet;
   each later one writes about 400 people. A list of 9,000 took about 25 calls and three minutes in a
   local test. If a reply is lost, call again: nobody is written twice.
5. **Read back** with `mango.data.import_status` and compare `holds_now` with the old tool.

```js
// A list of thousands is too long to write into a call by hand: read and compress it in a script.
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
const file = (name, source) => ({ name, source, gzip: gzipSync(readFileSync(name)).toString('base64') })
const files = [
  file('subscribed.csv', 'mailchimp-subscribed'),
  file('unsubscribed.csv', 'mailchimp-unsubscribed'),
  file('nonsubscribed.csv', 'mailchimp-non-subscribed'),
  file('cleaned.csv', 'mailchimp-cleaned'),
]
// tools/call mango.data.import_plan with { files, idempotency_key: crypto.randomUUID() }
```

An opt-out in any file wins, in this import and in every later one, and so does one that arrives
while the import runs. For a later export send all files again: new people come in, changed people are
updated and the rest is left alone. The owner's earlier answers do not count for new files, so ask
again; until then nobody already subscribed is taken off. Somebody who never confirmed can change from
pending to not subscribed; neither gets a letter. On named exports, keep each file’s name the same apart from its date. The page can then show the last answers. The owner takes them over with **Use these answers**,
types the source name and gives the new export time.

To take an import back, call `mango.data.import_apply` with `"undo": true` until `done` is true.
It works at any point, the latest import first. Every opt-out stays. Somebody who unsubscribed or was
edited after the import stays as they are and is counted in `kept`. Before the import has started the
same call withdraws the plan: the state is `cancelled` and nobody was written. The owner can withdraw a
waiting plan too, on the Import page. `import_apply` then answers `import_refused`, and
`import_status` says who withdrew it. Ask the owner before you send those files again.

An import sends no mail and starts no welcome series or flow. No answer holds an address. Mango
deletes what you sent when the import starts, when it is taken back, or after seven days without a
start. If policy holds a file upload for approval, Mango discards the files. The owner can import them directly on the Import page. Starting an import is `sensitive` and taking one back
`destructive`, each decided once with the number of people in it.

Read `newsletter_time_zone` in `mango.setup.status` before you give a letter a time. The move
does not bring the old product's zone. While `ask_owner` is not null, ask, then
[set it](#read-or-change-the-newsletter-time-zone).

To leave Mango, follow [Take your list to another tool](./backup-and-export.md#take-your-list-to-another-tool).
The owner downloads the contacts CSV. You can prepare the files and keep the sent letters.

## Check a policy limit

Reload open `/agents` tabs after the Worker update. A local owner can
edit the policy document there. For a paired installation use Business.
Check the original JSON in the editor and at the signer before parsing,
displaying, hashing or sending it. An old client can round first. Mango
cannot recover those digits or infer monetary units from the receipt.

Use exact nonnegative safe integers in the existing units and currency.
For example, a money rule with `"seed":"mango"` and
`"max_per_day":{"amount":250e-1,"currency":"USD"}` means exactly 25
in those units. The same check applies to `max.amount`. Duplicate decoded
names and fractions that round to an integer fail. On a refusal check
the indicated field against the original record. Keep affected approvals,
actions and paid reads on hold while the owner resolves any doubt.
Do not round, convert, reissue or retry to get a decision. A policy
receipt confirms adoption only. Native checks and consent still apply.

## Available tools

Use `tools/list` with the current Business credential. Mango checks the
sponsor’s active native and product owner roles on every request. The door
lists tools covered by effective scopes and answered policy classes. The
list is private to that caller. Request it again after a role, policy,
grant or settings change. This installation advertises
`tools.listChanged: false` and declines `subscriptions/listen`.

| Current owner settings | With `campaigns:send` | With `campaigns:delegate` |
| --- | --- | --- |
| No delegation | `schedule` for ordinary mail | None |
| Subject tests only | `schedule` for ordinary mail | `delegate` for tests |
| Retrospective review only | `schedule` for ordinary mail | `delegate` for ordinary mail |
| Both options | `schedule` for ordinary mail | `delegate` for either |
| Require two-person campaign approval | Neither tool | Neither tool |

Both scopes together show the union. Other tools keep their own scopes,
including cancellation. Under a review decision, `schedule` always waits
for a mark. Review an ordinary issue with `campaigns:read campaigns:send`
to see that path even when the owner allows retrospective review.
With delegation available, `campaigns:read campaigns:delegate` shows the
delegated path for an eligible issue.

- HTTP 403 `insufficient_scope` means the direct call lacks the named
  grant. HTTP 401 means the credential or sponsorship is unavailable.
  Stop and check access, including revocation and Business Stop.
- With the correct grant, `delegation_disabled` or
  `campaign.separate-approval` requires native action. A new scope cannot
  override the owner. After a settings change, review again to get fresh
  evidence. Restoring the same options does not restore the old ID.
- Listing cannot validate a particular issue or promise a policy outcome.
  Check the draft, frozen audience, sender, tracking, reviewer, limits and
  current decision. A plain issue cannot use a tests-only delegation.
  Cancellation still checks the original agent, Business and revision.

| Tool | Scope | Effect | Policy class | Contract |
| --- | --- | --- | --- | --- |
| `mango.setup.status` | `setup:read` | Read only | standard | MGMT-001 |
| `mango.settings.time_zone` | `settings:write` | Changes the newsletter time zone, moves no letter | standard | MGMT-001, CAMP-006, SURFACE-002 |
| `mango.settings.signup_form` | `settings:write` | Allows a website to show the sign-up form and sets how often it says you write | live | FORM-001, SURFACE-002, SURFACE-006 |
| [`mango.newsletter.report`](#check-a-scheduled-issue) | `reports:read` | Read only | standard | CONT-002, RESULT-001, REPORT-002, SURFACE-007 |
| `mango.audiences.list` | `campaigns:read` | Read only | standard | CAMP-002, SEG-001 |
| `mango.segments.preview` | `segments:read` | Inspect a managed segment or count a proposal | standard | SEG-001, SEG-002, AUD-002 |
| `mango.segments.manage` | `segments:write` | Create, edit, retire or reverse a managed segment | standard | SEG-001, SEG-002, SURFACE-002 |
| `mango.contacts.tag` | `contacts:tag`, with `emails` also `subscribers:read` | Adds tags to people in Mango or takes them off | standard | CONT-015, SURFACE-002 |
| `mango.issues.draft` | `campaigns:write` | Saves a draft | standard | CAMP-002, AGENT-007, SURFACE-002 |
| `mango.issues.review` | `campaigns:read` | Read only | standard | CAMP-004 |
| `mango.issues.schedule` | `campaigns:send` | Approves and schedules a reviewed issue | commitment, external, live | CAMP-004, SEND-001, SURFACE-002, SURFACE-005, SURFACE-006 |
| `mango.issues.delegate` | `campaigns:delegate` | Schedules a saved subject test or an email under explicit owner delegation | commitment, external, live | CAMP-004, SEND-001, SURFACE-002, SURFACE-005, SURFACE-006 |
| `mango.issues.discard` | `campaigns:write` | Discards an unscheduled draft | standard | CAMP-001, CAMP-002, SURFACE-002 |
| `mango.forms.report` | `forms:read` | Read only | standard | FORM-001, SURFACE-007 |
| `mango.issues.eligibility` | `reports:eligibility` | Read only | standard | AUD-005, AUD-007, SURFACE-007 |
| `mango.issues.compare` | `reports:comparison` | Read only | standard | AUD-004, AUD-005, AUD-007, SEND-004, EXP-001, SURFACE-007 |
| `mango.issues.cancel` | `campaigns:cancel` | Stops remaining deliveries on your schedule | live | CAMP-009, SURFACE-006 |
| `mango.subscribers.preference` | `preferences:read` | Read only | sensitive | CONT-004, CONT-006, CONT-016, SURFACE-007 |
| `mango.subscribers.confirmation` | `confirmations:read` | Read only | sensitive | FORM-001, FORM-004, SURFACE-007 |
| `mango.subscribers.welcome` | `welcome:read` | Read only | sensitive | FLOW-013, SURFACE-007 |
| `mango.subscribers.trace` | `confirmations:trace` | Read only | sensitive | FORM-001, SURFACE-007 |
| `mango.subscribers.unsubscribe` | `preferences:write` | Takes one reader off all marketing email | standard | CONT-004, CONT-008 |
| `mango.subscribers.status` | `subscribers:read` | Read only | sensitive | CONT-004, CONT-006, SURFACE-007 |
| `mango.subscribers.stops` | `subscribers:read` | Read only | sensitive | CONT-006, CONT-027, SURFACE-007 |
| `mango.subscribers.left` | `subscribers:read` | Read only, answers with the addresses of people who left | sensitive | CONT-006, CONT-013, CONT-027, SURFACE-007 |
| `mango.subscribers.stop_all` | `subscribers:write` | Records "never write to me again" for one person | standard | CONT-004, CONT-008, CONT-013, CONT-027 |
| `mango.subscribers.signup` | `subscribers:write` | Mails a sign-up confirmation, subscribes nobody | external | FORM-001, FORM-004, CONT-008 |
| `mango.subscribers.move_address` | `subscribers:write` | Moves a reader once the new inbox confirms, or asks the owner | standard, external | CONT-004, CONT-008, CONT-013, FORM-001 |
| `mango.subscribers.set_preferences` | `subscribers:write` | Sets one reader’s topics, pace or pause | standard | CONT-004, CONT-016 |
| `mango.stops.read` | `stops:read` | Read only | standard | CONT-004, CONT-006, CONT-013, CONT-027 |
| `mango.stops.take` | `stops:write` | Ends all marketing to people who said stop to another tool | standard | CONT-004, CONT-006, CONT-013, CONT-027 |
| `mango.forms.draft` | `forms:write` | Saves a private page revision | standard | FORM-001, FORM-004, SURFACE-002 |
| `mango.forms.review` | `forms:inspect` | Read only | standard | FORM-001, FORM-004, SURFACE-007 |
| `mango.forms.publish` | `forms:publish` | Activates a reviewed signup page | commitment, external, live | FORM-001, FORM-004, SURFACE-002, SURFACE-005, SURFACE-006 |
| `mango.forms.measure` | `forms:measure` | Read only | standard | FORM-005, REPORT-005, SURFACE-007 |
| `mango.forms.unpublish` | `forms:unpublish` | Retires the exact public page | live | FORM-004, SURFACE-006 |
| `mango.flows.options` | `flows:read` | See triggers, dates and owner reasons | standard | FLOW-002, SURFACE-002, SURFACE-007 |
| `mango.flows.draft` | `flows:write` | Save a welcome or customer flow draft | standard | FLOW-001, FLOW-002, FLOW-004, FLOW-007, FLOW-012, FLOW-015, SURFACE-002 |
| `mango.flows.preview` | `flows:read` | Check one saved revision and who would get it | standard, sensitive | FLOW-008, MSG-007, SURFACE-007 |
| `mango.flows.activate` | `flows:activate` | Activate or resume a bounded welcome or customer flow | commitment, external, live, money | FLOW-008, FLOW-009, SURFACE-005, SURFACE-006 |
| `mango.flows.report` | `flows:read` | Reconcile counts | standard | FLOW-010, FLOW-013, SURFACE-007 |
| `mango.flows.pause` | `flows:pause` | Pause or retire your series or flow | live | FLOW-011, SURFACE-006 |
| `mango.outside.list` | `events:read` | Read only | standard | CONT-004, CONT-006, SURFACE-007, SURFACE-009 |
| `mango.switchon.record` | `campaigns:write` | Records what you would have sent, never sends it | standard | CAMP-002, SURFACE-002 |
| `mango.switchon.load` | `campaigns:write` | Loads past sends made outside Mango for comparison | standard | CAMP-002, SURFACE-002 |
| `mango.switchon.read` | `campaigns:read` | Read only | standard | CAMP-002, SURFACE-007 |
| `mango.data.import_plan` | `data:import`, with `files` also `subscribers:read` | Previews an audience import, writes nobody | standard | CONT-004, CONT-010, CONT-038, SURFACE-002 |
| `mango.data.import_apply` | `data:import` | Writes a planned import, or takes it back | standard, sensitive, destructive | CONT-004, CONT-010, CONT-038, SURFACE-002 |
| `mango.data.import_status` | `data:import` | Read only | standard | CONT-010, CONT-038, SURFACE-007 |

<!-- Tool table generated from agent-surface.json. -->

See [Prepare a newsletter audience](newsletter-segments.md) for one manager
grant, a worked segment, copied draft rules, consent checks and reversal.
For a [handover](newsletter-segments.md#hand-one-segment-to-another-agent),
the sponsoring owner chooses a second agent’s proposal in Settings.
Include the current `handover_id` in preview, edit and private draft calls.
The handover cannot schedule or retire anything.

## Hear what readers did

`mango.outside.list` with `since` lists what readers did here, oldest first: ids and times,
never a name, an address or their words. Each event names the read that shows it in `open`.

| `kind` | One event for | `open` |
| --- | --- | --- |
| `signed_up` | each UTC hour in which somebody confirmed a sign-up | `mango.audiences.list` for that hour |
| `asked_to_stop` | each UTC hour in which somebody stopped the emails or reported them as spam | [`mango.subscribers.left`](#keep-another-tool-in-step) since then |
| `changed` | each time a reader saved their choices or confirmed a new address | `mango.subscribers.status` with `contact_id` |

`waits` is false for all of them: Mango welcomes, stops and remembers by itself. An hour
with three thousand stops is one event, and `at` is the first of them. What you, the owner, an
import or an integration recorded is not listed, nor is anybody who was erased. Text
messages are not listed. The answers a reader typed on their choices page are in
`choices.answers` of `mango.subscribers.status`, with links and addresses taken out.

## Take a reader off the list

A reader writes to the company and asks to stop getting email. Use
`mango.subscribers.unsubscribe` with `preferences:write`:

```json
{
  "name": "mango.subscribers.unsubscribe",
  "arguments": { "email": "reader@example.test", "reason": "email",
    "idempotency_key": "stop-1" }
}
```

`reason` says how they asked: `email`, `support`, `phone` or `in_person`.
Mango records it with the agent in the contact's history, as if the owner
had recorded the opt-out on the contact's page. The reader gets no more
marketing email, including issues already scheduled, and customer flows stop
too. The final check before each send applies it.

It works one way. No input subscribes anybody, changes another channel or
lifts an opt-out. Only the reader can join again, by signing up and
confirming. Repeating a call changes nothing. If the reader signed up again
and asks once more, the new request counts.

The answer is the same whether or not Mango knew the address. An unknown
address is still kept off later imports, as a hash. So `opted_out` does not
say whether the address was on the list. Do not tell the reader it was.
`mango.subscribers.status` can tell you. If company policy holds
the call, the owner sees the address on `/agents`. Email goes on until the
owner says yes, so say that the request is urgent. A late yes also ends a
sign-up the reader made meanwhile, and the page says so. Erasing the contact
removes the address there.

## Answer a reader who writes

A reader writes to the company about the newsletter. Six tools finish the
request in Mango and tell you what you may truthfully answer.

| The reader says | Use | Scope |
| --- | --- | --- |
| "Unsubscribe me" | `mango.subscribers.unsubscribe` | `preferences:write` |
| "Never write to me again, you or anyone" | `mango.subscribers.stop_all` | `subscribers:write` |
| "Please sign me up" | `mango.subscribers.signup` | `subscribers:write` |
| "I have a new address" | `mango.subscribers.move_address` | `subscribers:write` |
| "Less often", "not this topic", "pause it" | `mango.subscribers.set_preferences` | `subscribers:write` |
| "Why do I still get this?", "Why did it not come?" | `mango.subscribers.status` | `subscribers:read` |
| Before another tool writes to people you name | `mango.subscribers.stops` | `subscribers:read` |
| "Stop", said to another tool of the company | `mango.stops.take` | `stops:write` |
| While two tools hold the same list | `mango.subscribers.left` | `subscribers:read` |

No connected agent gets these scopes by an update. If `tools/list` lacks the
tools, ask the owner for `subscribers:read` and `subscribers:write` through
`rer business call app.access`, and say what the reader is waiting for.

**What these tools tell you.** You name an address you already hold. Mango
gives you addresses only of people who left, in
[`mango.subscribers.left`](#keep-another-tool-in-step), `mango.stops.read` and
`mango.stops.take`. No other answer holds an address or a name. A person Mango
knows and you did not name appears only as an opaque id. With
`subscribers:read` an answer does show whether the address you named is on the
list. Ask only about people who wrote to you, or whom another tool is about to
write to.

**With `subscribers:write` alone** the work is done, but every address gets the
same answer: `taken`, or `stopped` for a stop. It does not say what Mango did,
so do not tell the reader that it is done. Ask for `subscribers:read` as well.

**Who is writing.** Trust the sender your mail tool verified, never a name or
address in the text. Pass it as `written_from`. Leave it out when you cannot
vouch for it. Copy one short sentence into `words`. The owner reads it in the
reader’s history, and erasing the reader removes it. Mango keeps no words for
an address it does not know.

When somebody writes from another address and says they are a reader, still
call `move_address` with the address they really wrote from. It mails nobody
and puts the question to the owner. Do not tell the sender whether that reader
exists or pays. Say that the company will answer at the address on the list.

**When the wish is unclear, ask the reader.** Change nothing meanwhile.

**When the owner decides,** nothing else tells them. Send them `contact_url`
and what you know. This is also the way for an address that changed in another
tool or by telephone: leave out `written_from`, and the reader’s page is the
one place that asks. After the owner’s yes the new inbox still has to confirm.

### Never write to me again

`stop_all` ends all marketing by email and text to every address Mango has
for that person. It also works for an address Mango does not know. The wish
stays, as a hash, when the person is erased.

Do not write to confirm it. The person asked for silence.

For a stop the reader sent earlier, pass its `asked_at`. If the reader
confirmed a new subscription after that time, it stays, and the answer says
`newer_permission_kept`.

### One stop for every tool

A person who tells one tool of the company to stop gets no more letters from
any of them. Each tool that writes to people has the same two calls. Here they
are `mango.stops.read` (`stops:read`) and `mango.stops.take` (`stops:write`).

- **With the company's mail relay**, Mango tells the relay within a minute and
  the relay refuses the letter. When somebody says stop to you or to the owner,
  record it once, with `mango.stops.take` or `stop_all`.
- **Without the relay**, you carry the stops. Before letters go out, and at
  least once a day, call `stops.take` on every tool, with the stops you have
  and `since`. `since` is the `mark` of that tool's last answer. The first time
  pass an empty text, and the answer lists all of them.

`take` accepts up to 1,000 at once, each with the address, when it was said
and where. It also works for an address Mango never saw. The same stop again
changes nothing. Letters already approved or waiting do not go. Text messages
end as well. A stop holds for every address Mango has of that person, also after
they moved to a new one, and for both spellings of an accented domain. A stop
said again later is kept and handed on with the later time. A subscription the
person confirmed here after the stop stays and comes back in `newer_yes`. An erased person stays erased. Nothing here ever
lifts a stop: the person signs up again themselves. That new yes counts for
Mango alone. Never carry it to another tool. `read` keeps listing their stop,
which holds in the other tools.

A stop recorded by mistake cannot be taken back, by you or the owner. So take
it only from what the person wrote or from a state you have just read in the
other tool, never from a list saved earlier.

Mango hands on everybody who ended all its mail: the unsubscribe link, a letter
marked as spam, all mail turned off on the preferences page, a stop you or the
team recorded, and an unsubscribe carried in from an earlier tool. It keeps to
itself a topic turned off, a pause or a slower pace, because leaving one
newsletter is not "do not write to me". It hands on no bounce and no block by
the company, because the person said neither. `address_unknown` counts stops kept
only as a hash, whose address Mango cannot give you.

Before another tool writes, pass up to 50 addresses to `stops`. Answers keep
your order. `everything` means never write again. `marketing_email` means the
newsletter and other marketing. `null` means no stop is recorded. It is not
permission. With `since`, newer stops at addresses you did not name are
counted by opaque id, so you know there is something left to look for.

### Keep another tool in step

`mango.subscribers.left` lists who has left since a moment, oldest first, with
the address, the time and the way. Use it to stop mail in the other tool while
the company uses both.

Four reads tell of people who left. They read the same records:

| You want | Use |
| --- | --- |
| To hear that somebody stopped, with no address | `mango.outside.list`. Its event opens `left` |
| Everybody Mango writes to no longer, failed mail and blocks included | `mango.subscribers.left` |
| What people said, to carry it round all tools of the company | `mango.stops.read`, `mango.stops.take` |
| To check up to 50 addresses you hold | `mango.subscribers.stops` |

```json
{
  "name": "mango.subscribers.left",
  "arguments": { "since": "2026-01-31T09:00:00Z", "limit": 50 }
}
```

An agent that already has `subscribers:read` can use it without a new grant,
and it is the one tool with that scope that hands out addresses. An owner who
does not want that can hold or block `sensitive` reads in the Business policy.

A page holds up to 50 addresses. While `more` is true, call again with the
same `since` and the `cursor`. Keep the last cursor and carry on from it later.
People who leave between two pages come on a later page. A stop that reaches
Mango late, such as a delayed bounce report, an import or a stop passed with
`asked_at`, keeps its own earlier time and can fall before your cursor. So once
a day also read again without a cursor, from a few days back. Stopping the same
address twice does no harm.

| `way` | What happened |
| --- | --- |
| `unsubscribed` | The reader stopped the newsletter, or somebody recorded that wish |
| `complained` | The reader marked an issue as spam |
| `bounced` | Mail to the address failed. The reader did not ask for that |
| `blocked_by_owner` | The company blocked the address |
| `removed_at_provider` | The mail provider or the earlier tool had taken the address off |
| `not_known` | Mango writes to it no longer, and no record says why |

`also` names other ways on record for the same address. `left_at_is` says what
`left_at` means: `as_recorded`, `at_the_latest` when an import told Mango, or
`not_known` with an empty `left_at`. Addresses without a time come first.

Somebody who left and confirmed again is not listed.
`still_subscribed_at_another_address` means that only this address ended. An
address comes again when something new is recorded about it.

Erased people are never listed. For a stop whose contact is gone, Mango holds a
hash and no address, so the list neither shows nor counts it. Pass the
addresses the other tool holds to `stops` to find those. An opt-out that an
import adds to a contact an earlier import still holds, or that a restored
contacts file brings back, keeps the time the address had before. Read from
before that time, or ask `stops`.

### Please sign me up

With `subscribers:read`, read `status` first. `said_stop` means this person
left earlier. Mango mails them nothing, not even a confirmation, so do not
call `signup`: the owner would be asked for something that cannot work. Send
them the `signup_url` from `status`, because only they can join again.

`signup` mails the ordinary confirmation and records where the request came
from. The person is subscribed only after pressing the link. Tell them so. The answer keeps the state
of the moment in `as_of`, also when you collect it later. `status` says whether they
pressed the link. If
the call waits for a person, `/agents` shows the address, how they asked and
`came_from`. `confirmation_accepted` means the mail provider took it, not that
it arrived. Without `subscribers:read` the answer is `taken` for everybody and
gives `signup_url`, which works for the ones who left too. If an answer says
`signup_page: blocked`, ask the owner first and send no link yet. With Run Edit Run as the only
mail connection a confirmation needs the reader’s own check on that page, so
the answer is `reader_must_use_form`.

### I have a new address

The reader stays the same reader. Topics, pause, history and paid access come
along, and so does a stop. Mango needs two proofs:

1. The new inbox confirms. Mango mails a link there. This shows the address
   works and belongs to somebody who wants the letter. With Run Edit Run as the
   only mail connection Mango cannot mail that link by itself. The reader first
   signs up with the new address at `signup_url` and presses the link they get.
   The owner’s yes then finishes the move, so ask for it only after that.
2. The old address wrote the request, shown by `written_from`. The link alone
   would let a stranger take over somebody’s paid access.

Without the second proof, or when both addresses are already on the list, the
owner decides on the reader’s page. The answer gives `contact_url`. A yes joins
two records for good, so it is never yours to give. Do not unsubscribe one of
the two as a shortcut. That records a stop, and a later join would carry it to
both. Until a move is done,
issues go to the old address. A copy that already waits when the reader confirms
follows them to the new address, once, after every check is made again. It is
left out when a first try was already made, when mail to either address was
stopped or failed, or when a joined record already got it. A welcome or customer
message does not follow. `last_issues` then says `destination-changed`, and the
owner’s report counts it as “reader moved to a new address”. The reader gets the
next issue. Call again with a new key to see where it stands.
It never sends a second mail. `status` for the new address says whether the
reader pressed the link. The payment provider keeps its own address for
receipts.

### Why did it come, or not come

`status` keeps four things apart. `said_stop` is the reader’s own wish.
`mail_failed` means mail did not arrive. `blocked` is the company’s or
provider’s decision. `permission: none` means the person never agreed.

`last_issues` says what became of each of the last five. `delivered` means the
reader’s mail provider took it, and it may be in spam. `accepted_delivery_unknown`
and `unclear` stay unknown. Mango never sends an issue twice, not even then.
Give the reader `read_online` when it is set. It is null when the issue is not
on the public archive. The owner can then forward a copy by hand. An unclear outcome does not hold
back later issues beyond the usual pause between two. `next_issue` says what
would stop the next one and until when.

`paid_access` says whether paid access is on. A plan that ends does not turn
the paid topic off. If the topic is still on, the answer says so, and
`set_preferences` turns it off. An issue for paid readers only leaves them out
either way.

### Topics, pace and pause

`set_preferences` offers what the reader’s own page offers. Less mail needs
only their wish. More mail also needs `written_from` to be that address. It
subscribes nobody and lifts no stop. Issues that go out during a pause are not
sent later.

For a pause pass one of two. `pause_days` is 30, 60 or 90 from now, and 0 ends
a pause. `pause_until` is a date such as `2026-01-31`, at most 90 days ahead.
Pass the first day the reader wants mail again. The pause ends when that day
starts in the newsletter’s time zone, and it needs nobody to end it. The
answer gives the exact moment in `paused_until`. `status` names the zone and
the last day you can pass.

`status` lists the topics this reader can turn on or off. If that is only
`newsletter`, there is no topic for one kind of letter, such as event mails.
Do not turn `newsletter` off for that. Tag the reader with
`mango.contacts.tag`, save an audience that leaves the tag out with
`mango.segments.manage`, and send that kind of letter to that audience. Tell
the owner its name.

## Tag people in Mango

Use `mango.contacts.tag` with `contacts:tag` to add tags, take tags off, or
both, for up to 5,000 people a call. No earlier grant includes this scope.
Naming people by `emails` also needs `subscribers:read`, because the counts show
which addresses Mango knows. With `audience_id` you need `contacts:tag` alone.

```json
{"name":"mango.contacts.tag","arguments":{
  "emails":["reader@example.test","guest@example.test"],
  "add":["market-day"],"remove":["prospect"],
  "idempotency_key":"..."
}}
```

Pass the addresses you hold in `emails`, or the newsletter or a saved segment
from `mango.audiences.list` as `audience_id` to tag everyone in it now.
Everyone changes together or nobody does. The answer never repeats an address:

| Field | Meaning |
| --- | --- |
| `people` | People in Mango this call was about |
| `tags` | For each tag, how many `changed` and how many were `already_so` |
| `not_in_mango` | How many usable addresses Mango does not hold. It adds nobody and never says which. `null` with `audience_id` |
| `unusable_rows` | Row numbers, counted from 1, of empty, invalid and repeated addresses. The other rows still count |

A tag is never consent. Nobody's status, evidence, topics or flows change and
nothing is mailed. A tag set here sits over imported and synced tags. One you
take off stays off when an import or a connected tool brings it again, until
you add it with this tool or staff add it in **Audience**.

To undo, call again with `add` and `remove` swapped. People counted in
`already_so` would change too. Count the people behind a tag with
`mango.segments.preview`, using the same spelling and capitals.

Policy sees this as `standard` with the number of people found in Mango. While
a call waits for approval, Mango keeps contact IDs instead of the addresses.
An approval changes the people found when you asked, even if the segment has
changed since. The activity log names the agent, the owner it acts for, the
tags and the counts.

## Check one known subscriber

Suppose two senders each call their newsletter *Bulletin*. A manager needs
to know whether the existing record for Orchard’s Bulletin carries a
withdrawal. Even identical signup or delivery totals tell you nothing
about this record. `mango.newsletter.report` and `mango.audiences.list`
offer counts and previews. Neither resolves an individual choice.
Identify the list by the email sender and message category on the native
consent record. Saved segments, campaign audiences, public preference
links and names cannot identify it.

1. The owner grants the manager’s company agent only `preferences:read`
   for this installation. Use the paired Business access flow above and
   check `tools/list` for `mango.subscribers.preference`. Reporting and
   campaign grants alone cannot use it. Policy evaluates one `sensitive`
   record of kind `subscriber_preference`. Autonomous policy needs no
   further click. Review and prior approval still apply where configured.
2. In an existing signed-in session, the owner checks the agent ID and
   sponsor in `GET /agents/api/agents`. Open the already known contact
   with `GET /api/contacts/CONTACT`. In `consent`, verify the intended
   email destination, `brandOrLegalSender` (Orchard) and `messageCategory`
   (Bulletin). Use that row’s `id` as EVIDENCE. If the contact, destination
   or list is uncertain, stop. Only the owner makes these native requests.
   Never ask for the owner’s session, a signup token or an address to try.
3. Confirm the intended client ID and consent ID with the owner from the
   current Business delegation. Stop if either is unknown. In the same
   owner session request
   `GET /api/contacts/CONTACT/preference-reference/EVIDENCE?agent_id=AGENT&client_id=CLIENT&consent=CONSENT`
   with URL-encoded identifiers. Never put credentials in the URL. Keep
   request URLs private. Pass only the returned `list_ref` and
   `subscriber_ref` privately to that agent for this task. Keep the pair
   together and out of logs. It expires at `expires_at` after 24 hours.
   It binds the installation, Business, owner, agent, client, consent,
   email evidence row, address record and sender/topic. Issuance checks
   the owner's selection against delivered exclusions. The signed caller
   must match that selection at use. The pair grants no access on its own.
   After a change of client or consent, discard the old pair and obtain
   fresh references under the new delegation.
4. With current Business access call MCP `tools/call` with these parameters,
   substituting the pair in memory.

```json
{
  "name": "mango.subscribers.preference",
  "arguments": {
    "list_ref": "<list_ref>",
    "subscriber_ref": "<subscriber_ref>"
  }
}
```

A `resume_required` answer contains no evidence. Only a successful
authorized read can supply evidence. For `status: available`, report the facts at `as_of` (UTC).

| Evidence | What the manager can say |
| --- | --- |
| `preference.state = unsubscribed` | A `sender_topic` withdrawal applies to Orchard’s Bulletin, or an `email_opt_out` applies across email for that destination. Use the recorded `at` time. An operator or import can record an email opt-out. Avoid naming an actor. |
| `suppression` present | The destination suppression ledger or channel status records a block. It can coexist with a withdrawal. The cause and actor remain private. |
| `confirmed_subscription` | Mango holds a confirmation time for this exact email list on a confirmation-required record. This can be a confirmation time carried in from an import. Only a later matching Mango confirmation (`mango_reconfirmation`) can establish this state over a retained withdrawal. |
| `unknown` | Evidence is missing, pending, single opt-in, restricted or otherwise insufficient. Check `other_restriction` and any active `paused_until` separately. |

For example, `unknown` with `suppression.source = email_suppression` means
“Email is suppressed. I can’t establish a list choice.” A null suppression
does not establish consent. Neither membership, a count, a delivery nor
this read establishes permission to send, historic eligibility, recipient
attribution or who personally made a choice. This tool cannot change a
contact, send, search by address, export or match people between accounts.
Without an attached email consent row there is no reference, even if a
detached suppression survives. SMS, frequency eligibility and historical
reconstruction are outside this read.

An expired, mismatched, erased or stale reference returns `unavailable`
without confirming existence. Pending erasure closes reads. Never replace
missing evidence with a guess. On a hold, wait for the owner’s decision at
`/agents`. The approval summary names the task without identifying the
subscriber. Approval records no answer. [Collect the approved result](#collect-an-approved-result)
with the same pair and `requestState` under current access for the same agent,
while the pair has time left. The consent it was asked under and the decision
must still be valid.
After a lost reply, those inputs can return the same receipt with different
current evidence. A fresh call can incur another policy decision. Stop on
refusal, Pause, Stop or withdrawal. Discard the pair when the job ends.

## Trace one signup confirmation

A hosted form and a published newsletter page both answered HTTP 202.
Both contacts are pending. Neither has a campaign step. To answer a
manager asking what happened to one confirmation, start with that exact
capture. The response and current subscription state cannot answer it.

### With a known form receipt

Suppose Orchard holds a signup for investigation after a reader reports
no mail. The company delegates `confirmations:trace` to its manager’s
agent for this installation. Request that scope through Business and
check `tools/list` for `mango.subscribers.trace`. Company policy evaluates
one `sensitive` record of kind `signup_confirmation` and audits the call.
Autonomous policy needs no owner lookup or click. Review, approval,
limits and blocks still apply. This delegation covers any eligible form
receipt the agent knows. For owner selection of each individual capture
use the separate pair procedure below. Neither scope includes the other.

1. Take the selector from the original signup exchange. For example,
   Orchard’s same-origin form client posted `{"embedded":false,"medium":"email"}`
   to `/subscribe/info` for this one submission. The public 201 response
   contained `receipt` and `headline`. The client sent that exact receipt
   as `formReceipt` with the reader’s normal affirmative `POST /subscribe`.
   It requests a new view before every later POST, including a retry.
   The standard hosted form also sends a receipt when measurement
   succeeds, but reuses it for a retry after an error or lost reply.
2. The intake client can pass just that value and the original `embedded`
   flag privately to the manager’s authorized case. For an embedded
   view the flag is `true`. Keep them out of URLs, logs, tickets and
   reports. Omit the address, challenge and confirmation link. HTTP 202
   contains no selector and says nothing about a capture or send.
3. For that single case, call MCP `tools/call` with these parameters,
   replacing the synthetic example with the exact value already held.

```json
{
  "name": "mango.subscribers.trace",
  "arguments": {
    "form_receipt": "6936952a-d7a7-45cd-82c1-a675953602b2",
    "embedded": false
  }
}
```

A form receipt identifies a view, not a person. A pending repeat, a
refusal or a filled hidden field answers the same 202 without a capture,
so one view can serve a case with a handoff and a case without one. Counts
cannot prove a single POST, so Mango needs provenance. It answers only for
a view issued in the current trace epoch. This Worker records every POST
that names such a view, in hosted, embedded, kiosk, popup and landing
modes, with no address. The view also needs exactly one recorded POST and
exactly one newsletter capture, counting even detached links. Otherwise
the answer is unknown, whichever case you hold and in either order, even
after approval. Mango does not rely on anyone remembering how a view was
used.

Views shown before this check existed and views an earlier Worker issued
stay unknown. When an earlier Worker issues a view, every earlier view
becomes unknown too. An earlier Worker can also answer a POST on an older
view and leave no record, so the operator withdraws access and advances the trace epoch on every
return and restore, even if isolated, before opening ingress or collection. Mango also marks restored views as ineligible when
the import commits. All earlier views stay unknown, including
an approved read not yet collected. A view shown after the return works
without any further step. Never pick the latest, switch the flag to probe,
request a replacement view, search by address or replay the signup.
Missing, reused, mismatched or erased evidence means unknown. Published
pages, kiosks, popups, single opt-in without a confirmation request and
unmeasured forms have no such trace. An intake never forwards a submission
with the hidden `website` field filled.

On a hold, [collect the approved read](#collect-an-approved-result) with
the identical arguments and `requestState`. The approval stores no selector
or private answer. Collection rechecks both grants and reads current
evidence, so a POST recorded on that view after approval leaves it
unknown. A lost response can yield a later confirmation under the original
decision receipt. A different agent, client or consent cannot collect it.
Stop on refusal, Pause, Stop or withdrawal. Discard the selector when
finished. Withdrawing access cannot recall evidence already disclosed.

### With an owner-selected pair

1. Obtain separate Business access for `confirmations:read` and check
   `tools/list` for `mango.subscribers.confirmation`. Company policy
   evaluates one sensitive record of kind `signup_confirmation`.
   Preference, form and report scopes give no transport access.
2. The signed-in owner [checks the agent and known email consent row](#check-one-known-subscriber).
   Select the requested signup by its capture time and source. For a
   resubmission, verify which request the manager means. Stop if ambiguous.
   Request `GET /api/contacts/CONTACT/confirmation-reference/EVIDENCE?agent_id=AGENT&client_id=CLIENT&consent=CONSENT`
   privately with URL-encoded IDs from that delegation. Stop if any ID is
   unknown. Reissue for a changed client or consent. Give only the two
   returned references to that agent. The pair expires in 24 hours,
   applies only to this request and cannot replace a preference pair.
   Keep it out of logs.
3. Call MCP `tools/call` with the pair in memory.

```json
{
  "name": "mango.subscribers.confirmation",
  "arguments": {
    "list_ref": "<list_ref>",
    "subscriber_ref": "<subscriber_ref>"
  }
}
```

On a hold, [collect the approved read](#collect-an-approved-result) with
the original pair and `requestState`. Each collection reads current evidence
under both the original approval and the polling credential. Keep the
original receipt. Never replay a signup or handoff to fill a gap. Stop on
access loss, Pause, Stop or withdrawal. Discard the pair when finished.

### Read either result

For `available`, quote the UTC `as_of`, `surface`, `captured_at` and
`requested_at`. The request time records creation of a confirmation.
`attempt_started_at` dates the start of Mango's handoff work. It cannot
date the provider's response. All null fields mean unknown.

| Transport | Attempts | What the record proves |
| --- | ---: | --- |
| `accepted` | 1 | The transport accepted the handoff. Use `acceptance_recorded_at` only when Mango recorded that acknowledgment. |
| `rejected` | 1 | A definite rejection was recorded for this attempt. |
| `uncertain` | 1 | Mango attempted the handoff and could not establish acceptance. A response can be lost after acceptance. |
| `deferred` | 0 | A preflight deferral at `deferred_at` prevented handoff. A public sign-up is sent by itself once the sending pace allows, for up to a day. Read again later. Sign-ups through a Business tool’s mail key need the reader’s own check, so an unsent one ends and the reader signs up again. |
| `unknown` | null | Missing, incomplete or conflicting evidence. Preparation or authorization alone cannot establish an attempt. |

For example, report “Requested at 09:00 UTC. One attempt started at
09:00 UTC. Acceptance unknown. Mango recorded confirmation at 09:17 UTC.”
A later matching `confirmed_at` stands independently of the transport
outcome. It cannot prove inbox delivery, who clicked, current consent or
past eligibility. A later unsubscribe leaves history intact. Never resend
or change eligibility on this evidence.

A repeat while pending can return 202 without creating a second request.
A permanent refusal by the mail provider holds repeats back for an hour only.
A fresh capture after withdrawal has its own history.
Form submissions, confirmation requests, attempts, confirmations and distinct
confirmed addresses count different things. None counts unique people.
Never subtract these totals to infer failed deliveries.

**List carry alone is not fresh confirmation.** A list count or preference
can carry an imported time or an earlier confirmation for the same address.
Even on the same list, use the exact form receipt or a fresh owner pair. Never
mix a previous `list_ref` with the new `subscriber_ref`. A pending repeat
on page B can leave all captures on page A. If a later request on B follows
withdrawal, A's confirmation still belongs to A. Check each page separately
with `mango.forms.measure` and its own `form_id` under `forms:measure`.

For example, with separate `campaigns:read` access, call
`mango.audiences.list` with
`{"list":"newsletter","from":"2026-12-20","to":"2026-12-21"}`,
then move both dates forward one day. A request just before midnight UTC
confirmed exactly at midnight contributes to the first day's submission
rate as of the later read. Its confirmation falls in the second day's
`[from,to)` window. Check `confirmed_by` for imported times. Neither
window establishes a transport outcome.

Report unknown on refusal, `unavailable`, erasure or missing linkage. Do
not search for substitutes. An independently authorized, contemporaneous
request-to-handoff record and matching transport receipt would be needed
to resolve a gap. Delivery requires separate delivery evidence. Repeated
visitor activity needs its own linked intake history. Mango neither queries
external archives nor reconstructs missing history from current state.

## Check one reader against a welcome step

Before proposing email for one known reader, keep the plan and time
window private. A welcome report counts copies across readers. A current
list preference cannot tell you when step two is due.

### Delegate known readers once

1. Grant the manager’s agent explicit `welcome:read` through Business for
   this installation. Check `tools/list` for `mango.subscribers.welcome`.
   Each call reads one reader and incurs its own sensitive
   `subscriber_welcome` decision and audit. Autonomous policy needs no
   approval. Review, approval, limits and blocks still apply. No sending
   or activation grant is needed to read.
2. **Prepare the complete selection before sending it.** Each successful
   PUT replaces **all** readers for this manager and immediately invalidates
   the previous reference, even for an identical selection. A second PUT
   never appends. For 101 readers, send all 101 together. Sending 100 and
   then one leaves only the last reader.

   Choose 1–4,000 distinct addresses for one newsletter sender. Mango
   trims and lowercases them before checking for duplicates. Each must
   match exactly one current confirmed newsletter email consent for that
   sender. A duplicate, invalid address, missing or ambiguous match,
   opt-out, pause or suppression rejects the whole selection. Mango rejects
   oversized selections in full. A rejected request leaves the previous
   selection intact.

   At 4,000, adding someone requires choosing whom to remove and submitting
   the entire revised selection. If you need more, narrow the task or finish
   the first review before deliberately replacing it. Include every reader
   the manager needs at the same time in one request.

   Agree privately on a fixed order using labels such as A and B. Number
   them from 1 in the exact array order. Save that mapping with the returned
   reference. Never reorder the mapping or close gaps after opt-out. Start
   a new mapping for each replacement. Only the owner handles addresses.

   The signed-in owner checks the agent and sponsor in
   `GET /agents/api/agents`, the client and consent IDs from Business and
   the exact newsletter sender. Use one same-origin request with the
   native owner session. This synthetic example selects A then B.

   ```http
   PUT /api/settings/welcome-readers
   Content-Type: application/json

   {
     "agent_id": "AGENT",
     "client_id": "CLIENT",
     "consent": "CONSENT",
     "selection": {
       "sender": "Orchard",
       "readers": ["a@example.test", "b@example.test"]
     }
   }
   ```

   No contact search or per-reader reference request is needed.
   A successful response contains only `{"welcome_ref":"<private value>"}`.
   Give the reference and agreed positions privately to that manager.
   Keep the order and reference out of logs.
3. The owner can sign out. With current Business access the manager calls
   MCP `tools/call` once for A, once for B and again for A later. Substitute
   the same private value each time. Positions start at 1 and only have
   meaning inside this exact delegation. A single selection of 101 readers
   supports calls at positions 1, 100, 101 and 1 again with the same reference.
   Each read returns at most 100 copies for that reader. `truncated: true`
   means earlier copies were omitted.

   ```json
   {"name":"mango.subscribers.welcome","arguments":{"welcome_ref":"<private value>","position":1}}
   ```

   ```json
   {"name":"mango.subscribers.welcome","arguments":{"welcome_ref":"<private value>","position":2}}
   ```

   ```json
   {"name":"mango.subscribers.welcome","arguments":{"welcome_ref":"<private value>","position":1}}
   ```

   The selection has no 24-hour expiry. Renew short-lived Business access
   under the same installation, Business, sponsor, agent, client and
   consent. There is no list operation. Never try positions to identify a
   person, send an address to MCP or use the reference in another tool.
   Treat a lost association as unknown.
4. Only `available` supplies evidence. If policy holds a read, [collect it
   after approval](#collect-an-approved-result) with the identical
   arguments and original `requestState`. Both the original authority and
   the polling credential must still hold, though the credential that asked
   may have expired. A retry can show newer facts
   under the same receipt. Stop on refusal, Pause, Stop, withdrawal,
   retirement of access, pending erasure or `unavailable`. Neither an
   approval nor a new credential restores a withdrawn selection.

### Replace or withdraw the selection

A successful PUT replaces the whole selection for that manager and
invalidates the previous reference, even with the same reader order.
A rejected PUT leaves the previous selection unchanged. To withdraw,
the owner sends the same PUT with this body.

```json
{"agent_id":"AGENT","client_id":"CLIENT","consent":"CONSENT","selection":null}
```

Expect `{"withdrawn":true}`. Discard old selectors and outstanding
continuations. Also withdraw Business access when the job ends.
Withdrawal cannot recall evidence already disclosed. Opt-out, suppression
or erasure removes the affected position without moving anyone else.
Turning the newsletter topic back on or confirming again cannot refill it,
even if nobody checked during the withdrawal. This also applies to approved
reads awaiting collection. Only a deliberate new selection can restore
access. Business Stop removes the whole set.

The unpublished welcome pair was retired, including held collections.
Discard any such pair. Preference, confirmation, form trace, flow reports
and newsletter comparison retain their independent scopes and inputs.
No evidence grants permission to send, schedule, activate or retry.

### Compare a recorded step with a private window

For example, plan email for reader A during
`[2026-12-22T10:00:00Z, 2026-12-22T10:01:00Z)`. Compare UTC `due_at`
for each `queued` email on a live run with the inclusive start and
exclusive end. Inspect `deadline_at` and `next_attempt_at` separately.
The latter can move on retry. Check the recorded deadline even if the
timer lies inside the proposed window. Do not send the plan to the tool.

For a two-step series with a 24-hour wait, the same read can change
between a lost response, a signed provider callback and Cron. In this
example the callback arrives late and records acceptance at 10:00:15 UTC
the day before the proposed email. Mango has no handoff timestamp.

| Observation | Step 2 `projected_due_at` | Step 2 `due_at` | Step 2 attempts |
| --- | --- | --- | --- |
| First outcome unknown | null | null | 0 |
| Acceptance recorded, before Cron | 10:00:15Z | null | 0 |
| Cron stored the schedule | null | 10:00:15Z | 0 |

A waiting step on a live run can show a projection when the previous
step was accepted or delivered. Mango adds the saved delay to the handoff
time if recorded, otherwise to acceptance, then delivery if both are missing.
Treat the projection as a possible conflict pending a fresh read. Only the stored `due_at` answers
the scheduled-time question. A waiting step's hard deadline supplies
neither a due time nor a retry time.

Keep the plan for A fixed in the following two synthetic snapshots.

| Synthetic snapshot | A, step 2 due | B, step 2 due | Queued | A in window |
| --- | --- | --- | --- | --- |
| First | 10:00:15Z | 10:01:15Z | 2 | Yes |
| Swapped | 10:01:15Z | 10:00:15Z | 2 | No |

Both readers have the same confirmed preference in each example. Use A’s original
position for A’s decision. The two unlabeled times are identical
across snapshots. If the original association is lost, report unknown.
Keep each copy's `revision_in_snapshot` and `step` together. The ordinal
distinguishes revisions within this answer only. `version` tracks changes to that run. Never match ordinals across
answers. Only the same agent, sponsor, client and consent’s recorded activations
for that Business and email list are covered. A paused or retired run can
retain timers and history. Even a live queue may be held or blocked.
A new Business consent needs its own selection. A valid position can return
`history: "unknown"` with no copies under that consent while a step exists
under the original authority. Never infer a clear window or seek another
reader to fill the gap. `observed` covers just the returned copies.

### When the due time and provider acceptance disagree

Consider a second synthetic plan on 20 December 2026, from 10:00:00.100
UTC inclusive to 10:01:00.100 UTC exclusive. Keep the owner's original
selection for each request. Take a dated snapshot at the cutoff and a
separate observation at 10:05 UTC. Preserve the actual `as_of` of each
answer. All times below are UTC on the same date.

| Private selection | Step 2 recorded due | At cutoff | Acceptance visible by 10:05 | Total attempts | Delivery |
| --- | --- | --- | --- | --- | --- |
| A | 09:59:15.100 (−45 s) | One attempt, acknowledgment lost, outcome unknown | 10:00:18.000 (+17.9 s) | 1 | Unknown |
| B | 10:00:36.800 (+36.7 s) | Queued, zero attempts | 10:04:29.700 (+269.6 s) | 1 | Unknown |

A was due outside the minute. The late provider fact puts acceptance
inside it. Keep A's cutoff answer unknown and `handed_off_at` null.
B was due inside the minute and accepted later. B's recorded handoff
was 10:04:29.701. Only a separate delivery fact could establish delivery.
Neither copy warrants a retry. A subsequent read cannot fill in a missing
cutoff observation. Never join the two answers by timing, position or
totals to recover a lost association.

Swap those two histories while keeping the plan fixed on A. The same
report still counts one queued and one uncertain copy at cutoff, then
two acceptances with no observed deliveries. Now A was due inside the
window and accepted outside it. The current preference and the totals
cannot distinguish the two cases.

Check `attempts`, `first_attempt_at` and `handoff_started_at` separately
from `handed_off_at`, `provider_accepted_at` and `delivered_at`.
A recorded start can precede network work. Reconcile `handoff-unknown`
and failed lookups with `outcome_unconfirmed: true` privately without
replay. An expired lookup cannot settle a lost response. Acceptance
proves no delivery. Suppression, complaint, bounce and
unsubscribe clocks belong to the individual copy. Check current restrictions
with a separately authorized preference read. Neither read establishes
permission, frequency eligibility, receipt by a person or actual delivery
time in advance. Missing clocks, empty results, other channels, omitted
records and earlier states remain unknown. At most 100 copies appear,
newest runs first. Check `truncated`. A negative comparison covers only
the observed due times.

If authorized to retain evidence, capture only the necessary facts at
decision time in the owner's restricted record. Keep the original request
association by a one-use local label, the proposed channel and UTC window,
each answer's own `as_of`, relevant copy clocks, state, gaps and decision.
Minimize retention and honor withdrawal and erasure. Otherwise discard
after use. Keep credentials, references, addresses and reader maps out
of the evidence record. Do not join records across installations. Mango saves no plan or
snapshot for this read. Private policy, usage, approval and audit metadata
can remain. A later read cannot reconstruct what the manager knew then.

## First issue from a new installation

1. **Read what is missing.** Call `mango.setup.status` with `setup:read`. Its
   `mail` object says whether `signup_pages`, `signup_confirmations` and
   `newsletters` have what they need in settings. Each `missing` entry gives what it stops and
   the request to put to the owner in `ask_owner`. `sender_check_unknown`
   means the provider or DNS could not be read, so check again before asking.
   `provider_key` means the provider refused the key: the owner makes a new one.
   `schedule` says when the minute job that sends everything last ran and how
   it ended. No letter starts while that job stands still, however ready the
   mail settings are.
   `ready` and `configured` describe settings. They never prove delivery.
   `signup_form` says whether the public form at `/subscribe` takes a sign-up
   now. It can be `open` while `signup_pages` is `blocked`, because
   `signup_pages` speaks only of pages an agent publishes.
   `signup_pages` is `held` when they are complete but a published page of an
   agent is closed. `held_signup_pages` names each one with its `reason`
   (`paused`, `policy_changed` or `policy_expired`), what that means (`says`)
   and the call that brings it back (`next`).
   `mail.sender_check` says whether the owner's sender check is in force
   (`in_force`), the exact moment it ends (`ends_at`) and how an owner renews
   it, with the link. `local_ends_at` is the same moment in the newsletter's
   `time_zone`. The check lasts at most 30 days, and Mango sends no
   newsletter after it ends. Ask the owner to renew before you plan an issue
   past that moment. You cannot renew it yourself. `ends_at` is null when no
   check is in force, or when a receiving mailbox confirms the sender and
   Mango reads that evidence again itself. It is also null when newsletters
   go out through Run Edit Run. Then there is nothing to renew and
   `renew_url` is null too. `says` explains which. `in_force` is null when
   the provider, DNS or Run Edit Run could not be read.
2. **Settle the sender name before anyone signs up.** When
   `before_first_signup` is not null, ask the owner to save the name first.
   Readers agree to that exact name. A later change stops newsletters to
   everyone who signed up before it, and signing up again changes nothing
   for someone already subscribed. To reach them, the owner restores the
   earlier name and repeats the inbox check, then you save the draft again,
   which gives it the sender in Settings.
   The same answer carries `newsletter_time_zone`, the zone every newsletter
   local time is read in. When its `ask_owner` is not null, nobody has chosen
   one yet. Ask the owner, then
   [set it](#read-or-change-the-newsletter-time-zone).
3. **Publish the page** and share its link, as described in
   [Open a newsletter signup page](#open-a-newsletter-signup-page).
4. **Wait for readers to confirm.** Preview `newsletter` with
   `mango.audiences.list`. `eligible_count` covers confirmed readers who can
   receive mail now. Beside `preview`, `frequency-window` in
   `audience_exclusions` shows how many the 24-hour rule holds back. If
   `consent_scope_matches` is false, some readers agreed to another sender
   name or list.
5. **Write, check and send** with [the weekly issue](#the-weekly-issue), then
   read who received it, clicked and left in `mango.newsletter.report`.

With no mail provider connected, drafts, reviews and unpublished pages still
work. No confirmation or newsletter can leave. With the company's mail relay,
newsletters leave through it too, from `notifications@` the company's own
domain. Readers who did not confirm a subscription there, such as those just
imported, get none until the owner turns on mail to customers. Until then
`mail.newsletters` reads `confirmed_readers_only`. It reads `unknown` until
Mango has asked the relay for the first time. A relay without
`MAIL_SUBSCRIBE_SITE_KEY` carries sign-in and confirmation mail only, so
newsletters then need the owner's own SendGrid or Resend account.

## Put the sign-up form on the company's website

Mango hosts one sign-up form at `/subscribe`. A website shows it in a frame,
and only a website the owner has allowed can. Call `mango.setup.status` with
`setup:read`. Its `website_form` holds the form's `url`, the exact
`embed_code`, `allowed_sites`, `how_often` and the `consent_text` a visitor
agrees to. `next` says what is still to do. `popup_code` is null until the
owner turns on the desktop popup and a site is allowed.

Ask the owner for the website's address and how often they write. Then call
`mango.settings.signup_form` with `settings:write`:

```json
{ "name": "mango.settings.signup_form",
  "arguments": { "allow_sites": ["https://www.example.com"],
    "how_often": "One letter a month", "idempotency_key": "site-1" } }
```

Name each site as `https://` and its host, without a path. `www.example.com`
and `example.com` are two sites, so allow both if visitors reach both. The
answer returns the same `website_form`. Paste its `embed_code` unchanged where
the form belongs:

```html
<iframe src="https://news.example.com/subscribe" title="Subscribe to the newsletter" width="100%" height="960" style="border:0"></iframe>
```

Open the page and check that the form appears. On a site that is not allowed,
and on a copy of the page opened from your own computer, the frame stays empty.
If `mail.signup_confirmations` is not `configured`, settle that first, because
nobody can confirm yet.

The call has the class `live`, because visitors see the change at once. Where the
policy asks for approval of live changes, the owner approves the exact sites and
words first.

A new `how_often` changes what visitors agree to. A form that was already open
is refused once and asks the visitor to reload and agree again. People who
signed up earlier keep the words they agreed to. To take a site off, pass it in
`stop_allowing_sites` exactly as `allowed_sites` gives it. The bot check, kiosk,
popup, guide and opt-in settings stay with the owner. The owner sees the same
settings in **Audience → Hosted form and embed** and each change in Activity.

## Open a newsletter signup page

An empty list can collect its first subscriber. Use the same marketing
agent, sponsor and Business throughout. Discover the five page scopes above
with `tools/list`. Request only the ones needed for this job. Existing
`forms:read` covers the separate hosted and embedded report. The owner
controls the sender, postal address, provider and visitor verification.

For an orchard event, send these MCP `tools/call` parameters. Supply a
fresh `idempotency_key` for each new write. A new form needs one image, so
ask the owner for it before you start. Replace the image placeholder
with an approved public JPEG, PNG, GIF or WebP encoded as raw base64
(up to 96 KiB before encoding), or supply `image_sha256` for a public Mango
image instead. Use only public-safe copy and an HTTPS privacy link.
Each side of the image may be up to 4096 pixels. An existing image must
already have a native asset record and stored bytes. Use its known hash
only with permission to reuse it. These scopes cannot browse the library,
replace the bytes or revoke a shared media URL. Even a private draft can
refer to bytes already public elsewhere. Keep personal data out of images,
metadata and copy.

```json
{
  "name": "mango.forms.draft",
  "arguments": {
    "list": "newsletter", "slug": "orchard-days", "template": "event",
    "title": "Orchard days", "description": "Get our orchard newsletter.",
    "privacy_url": "https://orchard.example.test/privacy",
    "image_base64": "<approved image>", "idempotency_key": "<first save>"
  }
}
```

1. Read `structuredContent`. Save `form_id` and `revision_id`. For a revision,
   repeat the draft with both IDs, the same slug, a new key and the full
   fields, changing the title to “Spring orchard days”. Omit both image
   fields to retain the image. Templates are `event`, `waitlist`, `launch`
   and `giveaway`. Each sets its own button. A save leaves any live page alone.
2. Call `mango.forms.review` with `{"list":"newsletter","slug":"orchard-days"}`
   or use `form_id` in place of the slug. Check the latest copy, action,
   privacy link, image hash, frequency, consent text and proposed URL.
   Resolve blockers with the owner. Use the latest saved revision and digest
   together. A changed review needs a fresh decision.

```json
{
  "name": "mango.forms.publish",
  "arguments": {
    "list": "newsletter", "form_id": "<form_id>", "revision_id": "<revision_id>",
    "review_digest": "<review_digest>", "idempotency_key": "<publish>"
  }
}
```

3. The Business can allow publication directly, require approval before
   publication, request retrospective review or refuse it. For
   `input_required`, await the decision at `/agents` and [collect the approved result](#collect-an-approved-result). A review can be
   flagged to hold the page or undone to retire that exact publication.
   Publication sends no mail. Visitors must pass verification and confirm
   by email even if hosted signup uses single opt-in. Each confirmation
   request can incur normal mail costs and uses native signup allowances.
   Publication refuses a Business spend cap that Mango cannot enforce.
4. Read the form again. Require `state` equal to `published` and
   `published_revision_id` equal to the intended revision. Fetch `public_url`
   anonymously. Check HTTP 200, title, description, action, privacy link and
   consent. GET the same URL with `/info` appended and compare `page.url`,
   image and disclosure. Share the verified URL. Never submit someone’s
   address to test it. For an edit, repeat steps 1–4 on the same form.
   An older open page will ask visitors to reload before consenting.
5. Call `mango.forms.measure` with `{"list":"newsletter","form_id":"<form_id>"}`.
   Across retained revisions, `captures` counts recorded requests and
   `pending` counts unconfirmed, unexpired challenges. A visitor must
   affirmatively confirm. `confirmations` counts events and
   `confirmed_signups` counts distinct confirmed addresses. A later opt-out
   or suppression can overlap that history. Erasure removes linked evidence.
   These aggregates never establish permission to send.
6. To stop intake, review again. Call `mango.forms.unpublish` with
   `list`, `form_id`, the **published_revision_id** as `revision_id` and
   a new `idempotency_key`. Verify `retired`, null `public_url`, HTTP 404
   and retained measurements. The slug stays closed. Shared images remain
   public and a confirmation already handed off cannot be recalled.

After a lost reply, reuse the exact original arguments and key. Reconcile
the receipt against fresh review and public reads. A prior receipt can
outlive its page. Pause, a changed policy or one that was not renewed closes
delegated pages for the moment, also when the new policy still allows
everything. The visitor reads that with HTTP 503 and `Retry-After`, and
`held_signup_pages` in `mango.setup.status` names the page. Stop and revoked
authority close them with a 404. After a policy revision,
review a fresh save under current authority before republishing. The owner
can always retire a held page in **Audience → Signup landing pages**.

## Check signups and workload

Call `mango.forms.report` with `{}` to compare recorded hosted and embedded
form events and read current signup allowances. Global minute and hour
allowances, network hour allowances and per-destination confirmation
limits protect intake. The owner can adjust signup allowances in Settings.
A submission can be refused. A capture can still need confirmation.
`refusals` counts signups an allowance stopped, never mail.
`confirmation_mail` counts addresses by their latest signup, without naming
anyone: `failed` got no confirmation email, `outcome_unknown` may or may not
have got one, and `waiting` is sent by itself. `next` says what you and the
owner do. Mango never repeats an email with an unknown outcome. A later
provider event, relay answer or confirmation corrects the counts. An erased
person is no longer counted.
Use `mango.audiences.list` for confirmed opt-ins, then preview an audience
by passing just `{"audience_id":"newsletter"}` or a saved segment ID.
Preview uses the current sender and newsletter category. Review the saved
draft again before committing.

`audience_exclusions` in this preview, in `mango.segments.preview` and in an
issue review says why readers were left out. Each entry has a `reason` and a
`count`: your own rule's reason, or a check such as `email-suppressed` or
`frequency-window`. `null` means the reasons are unknown. One reader can count
under several reasons, so they need not add up.

`frequency-window` is the 24-hour limit between marketing emails to one
reader. It is measured at each check, so a later `send_at` does not clear it.
Approval freezes the list. If the review's `advisories` say people are left out
only for this reason, ask for approval after the time given there.
When it alone leaves nobody, the review's `audience.eligible` blocker gives
the time it clears. Wait until then and review again. Do not change the
audience. An earlier email with an unknown outcome counts as received from
its handoff, so waiting clears that too.

These tools count readers and never name them. To see who clicked an issue, or
to keep readers who are already in a deal out of it, follow
[Work beside a CRM](integrations.md#work-beside-a-crm).

For issue history start with `mango.newsletter.report` and `{"limit":50}`.
Pass `next_offset` as `offset` until null. `issue_total` counts all campaigns.
Concurrent edits can reorder pages, so check IDs and reread a particular
campaign with `campaign_id`. The page size limits only the returned issues.
Mango imposes no list-size subscription tier. Each import review still
holds at most 50,000 rows. Worker and database resources, company recipient
limits, frequency, sender checks and provider pacing still constrain sends.
Do not split a send to bypass a policy limit.

## Manage a welcome series

The marketing manager can welcome **new, confirmed newsletter subscribers**
without access to reader records. Use the Business grant at `/mcp`. Request
`flows:write flows:read flows:activate flows:pause` for the complete job,
or only the scopes needed. Check `tools/list` again after any change.
Issue, form and reporting grants do not authorize these tools.

### Set the boundary once

The paired owner verifies the sender and chooses **Flows → Delegate welcome
sending**. Set a subscriber ceiling per series, the days one series runs, a
shared attempt ceiling per UTC day, a maximum price in whole USD cents per
attempt, and whether clicks may be tracked. A series runs 30 days unless the
owner sets another number, up to 365. Changing any limit retires the running
series, so ask for enough days and readers at the start. Check the provider terms first. Zero explicitly attests a
no-charge route. Leave delegation off if cost is unknown. A changed provider
connection needs a fresh owner decision. The owner controls privacy-sensitive
open estimates separately. A native two-person approval requirement blocks
agent activation.

The Business decides each write. An autonomous decision allows operation
without individual review clicks. A policy requiring approval returns
`input_required`. The authorized person checks the held price and scope at
`/agents`. After approval, repeat the exact call with its original key to
collect the receipt. A review decision holds delivery until the designated
reviewer marks it reviewed there.
A flag holds subsequent work. Review undo retires that activation. Welcome
mail always waits for required review, including when ordinary issues allow
retrospective review.

### Work through one series

1. Call `mango.flows.draft` with a fresh `idempotency_key` and
   `{"name":"Garden welcome"}` for the native two-email starter. For custom
   copy use this input with your fresh key added.

   ```json
   {
     "name": "Garden welcome",
     "messages": [
       {"delay_hours":0,"subject":"Welcome","preheader":"What to expect","html":"<p>Welcome to our garden.</p>"},
       {"delay_hours":24,"subject":"Next steps","preheader":"Growing herbs","html":"<p>Here are your planting tips.</p>"}
     ]
   }
   ```

   Use one to ten emails. Start at zero and wait 24 to 168 whole hours
   between messages. Mango generates plain text and manages the footer.
   Save the returned `revision_id` and `draft_stamp`. An edit uses a new key,
   the new draft input, the old ID as `previous_id` and its stamp. That
   supersedes the earlier preview. A running series keeps its frozen content.
   Use the same Business, manager and sponsor for delegated drafts.
   Native drafts can still be saved and opened in Flows. Only the linear
   welcome graph with an exit can activate here.

2. Call `mango.flows.preview` with the saved `revision_id`, `max_contacts: 4`
   and `tracking_enabled: false`. Read the copy, waits, per-email blockers,
   open estimates, analytics tags, price, limits and advisory `authority`.
   The preview reserves nothing. Do not proceed if a blocker remains.
   `to_resolve` explains each blocker, who can clear it and where.
   No address or subscriber link is needed.

   For this example, two emails to four new readers reserve eight external
   deliveries with new counterparties and one live change. At one USD cent
   per attempt, six possible attempts per email give a maximum commitment of
   48 cents to the existing provider. A positive price also invokes the
   money policy for that amount. Per-call and daily limits apply at admission.
   Mango refuses `spend.caps` because this door cannot enforce provider billing.
   Do not divide requests to evade a limit.

3. Copy the entire `activation` object unchanged to `mango.flows.activate`
   and add a fresh `idempotency_key`. Check `activated`, `operation_id`,
   `version` and `delivery`. A stale review requires a new preview. If the
   reply is lost, keep the original arguments and key. A retry can recover
   the original receipt, even after a later pause. Current policy can also
   refuse the retry. Reconcile the saved revision and the decision at
   `/agents` before considering any further write.

4. Call `mango.flows.report` with only `revision_id`. When you do not know it,
   `welcome_series` in `mango.flows.options` names the series that is live or
   paused, for whom it starts and when it ends. Check the current
   version, pending approvals, review state, `authority_current`, daily
   attempts and waiting confirmations. Each step counts enrolled, queued,
   waiting on the previous step, accepted, delivered, uncertain and skipped
   work. Check channel holds and exits. Acceptance can overlap delivery.
   Unique human clickers exclude classified automation. Image loads are
   estimates. Erasure can remove engagement and cost evidence. Costs are
   grouped by currency in millionths of a unit. Unpriced or uncertain facts
   are not proof of zero cost. Never retry an unknown handoff to find out
   whether it succeeded. Wait for reconciliation or escalate to the owner.
   Newsletter and welcome email share frequency protection. A lost response
   counts as received from its handoff, so it holds that reader on either
   path for the same 24 hours, even after a restart. When an issue reaches a
   reader less than 24 hours before their next welcome email, that email waits
   for the gap and the rest of the series follows it. An issue does not wait: it
   skips a reader who had a welcome email in the 24 hours before. The first
   welcome email does not wait either. Its frequency exit is
   final and ends the path. Late evidence can update the original outcome without reopening the skipped step.

5. Call `mango.flows.pause` with `revision_id`, the reported `version`,
   `action: "pause"` and a fresh key under the same Business, manager, sponsor
   and consent. Check `applied` and read the report again.
   Pause retains queued work and new confirmation evidence. Time
   windows continue. To resume, preview the same revision with the same
   limits and tracking choice and activate its new version. Resume requires
   a fresh decision on the full exposure and keeps the original capacity
   and end time. To replace a series, use `action: "retire"` first. Retirement
   is permanent. There is no automatic migration or resend of old work.

Only one series can be live or paused. Its days include waits: when they are
over it retires by itself, and readers partway through get no more of it. An
email that cannot go within six hours of being due counts as `expired`, for
example after a long pause, and that reader gets no more of the series. The
preview gives `lifetime_days` and `complete_for_signups_before`, the last moment
to confirm and still get every email. Activate a new draft once it has retired. The
scheduler looks for a first newsletter signup submitted and confirmed
after activation through `/subscribe`, a [landing page the owner published](./signup-and-consent.md#signup-landing-pages)
or a [managed newsletter signup page](#open-a-newsletter-signup-page). Publishing a page and activating a series require separate
grants. If you manage both, compare `mango.forms.measure` with the flow
report. Form counts include earlier signups. Closing the page stops new
captures. Use the flow controls to stop existing paths.

Earlier, unconfirmed, imported and returning subscriptions cannot start
a new path. The first window is
six hours from confirmation. Each later window is six hours from its due
time after the prior successful handoff, or from the end of the 24-hour gap it
waited for. A missed window or an ineligible
step ends that path. The shared 24-hour marketing frequency rule, sender,
permission, suppression, reputation and provider pacing checks still apply.
Even a local pacing deferral can consume a daily attempt. Stop, revocation,
expired authority or a changed policy holds future work. The owner can
withdraw and retire the series from Flows. Neither pause nor retirement can
recall a handoff already in progress.

## Write to a customer because of an event or a date

A customer flow writes to people your company already deals with. It starts
from a recorded event (`trial.started`, `trial.ending`, `job.completed`,
`subscription.canceled`, or another event already recorded here) or from a
date held on the contact, such as eleven months after `last_service`. It is
separate from the newsletter: nobody joins it, and no newsletter consent is
needed or created. Request `flows:write flows:read flows:activate flows:pause`.

### What only the owner can do

The owner opens **Flows → Reasons to write to customers** once and records:

- why the company may write to these people, in the owner's own words
- who it covers and which events or dates may start a flow
- one sentence that every message shows the reader
- the kind of message, the people per flow, the attempts per UTC day and the
  highest price per attempt. Zero attests a no-charge connection.

An agent can read a reason and rely on it. It cannot record, edit or widen one.

| Who is stopped | Marketing to an existing customer | Service message about something they bought |
| --- | --- | --- |
| Suppressed, bounced, complained, erased | Always | Always |
| Unsubscribed from any customer message | Always | Always |
| Opt-out recorded by the operator | Always | Always |
| Newsletter unsubscribe | Always | Only when made after the event or held date the message is about |
| Newsletter topic opt-out, pause or holdout | Always | No |

A reminder to buy again, an offer or a win-back is marketing. The owner picks
service only where the law allows a message about something the person bought
even after a newsletter opt-out. The preview, the owner page and the message
itself then say that it reaches people who left the newsletter. Both kinds
carry the newsletter's unsubscribe link and one-click header.

### Work through one flow

1. Call `mango.flows.options` with `{}`. It lists the supported events with
   the people recorded for each, the date properties, the owner's reasons with
   their limits, and flows already running. If `reasons` is empty, `next` holds
   the request to pass to the owner.

2. Call `mango.flows.draft` with a fresh `idempotency_key`. For the last days
   of a 14-day trial:

   ```json
   {
     "name": "Last days of the trial",
     "trigger": "trial.started",
     "goal_event": "subscription.created",
     "messages": [
       {"delay_hours":264,"subject":"Three days left","preheader":"Your trial","html":"<p>Hello {{displayName | fallback: there}}.</p>"},
       {"delay_hours":48,"subject":"Last day","preheader":"Your trial","html":"<p>Your trial ends today.</p>"}
     ]
   }
   ```

   The first `delay_hours` counts from the event. Each later one counts from
   the message before it and is at least 24. Any wait may be up to 8760 hours,
   a year. For a yearly reminder replace `trigger` with
   `"date_trigger":{"property":"last_service","months":11,"hour_utc":15}`.
   A date moved past the end of a month falls on its last day.

   `goal_event` is required: once it is recorded, the person gets nothing
   more. `goal_lookback_days` also counts a goal recorded that long before the
   trigger, for example 14 with `trial.ending`. `send_within_hours` (default
   48) drops a message that could not go out in time. `enroll_days` (default
   365, at most 730) is how long new events can start the flow. Pass
   `reason_id` when more than one reason covers the trigger. An unsupported
   trigger is refused and the supported ones are named. To replace a draft,
   pass `previous_id` with its `draft_stamp`.

3. Call `mango.flows.preview` with `revision_id`, `max_contacts` and
   `tracking_enabled`. Read `who` for the people the trigger names now, how
   many would get it, how many would not by reason, and the first messages per
   day. `complete` is false when there were too many people to check. Read
   `reason`, `permission`, `timing`, `stops_on`, `advisories` and the message
   text. `to_resolve` says what each blocker means, who can clear it and where.
   `owner_request` is there when the company's mail to customers and prospects
   is off. Ask the owner once, only when `ask_now` is true, and turn the flow
   on after they have. Until then its messages wait and end unsent.
   `include_people: true` adds up to 50 opaque contact IDs with each outcome.
   It is a sensitive read under company policy and returns no address.

4. Copy `activation` unchanged to `mango.flows.activate` with a fresh key.
   Company policy decides as it does for a welcome: act, wait for approval or
   wait for review. Several customer flows can run at once. A newer draft does
   not change a running flow.

5. Call `mango.flows.report` with `revision_id` for sends, exits by reason,
   people not started yet and the owner reason the sends rest on. Call
   `mango.flows.pause` with the reported `version` to pause or retire. To
   resume, preview and activate the same revision again.

### What to expect

- A message already due before activation is never sent. Importing years of
  old events starts only the people whose first message is still ahead.
- Each person enters a flow once and gets each message at most once. A
  repeated or older event changes nothing. When a newer event of the same name
  or a changed date moves the start by a day or more, the rest of that
  person's old path ends as `trigger-no-longer-true`. To write again the next
  year, activate a new flow. It skips anyone already written to about the
  same event.
- Everything is checked again just before each message: the goal, a reply, the
  event or date, the reason, permission, limits and Stop.
- Mango cannot read a mailbox. A reply stops the flow only when your inbox or
  help desk records an `email.replied` event for that contact. The same is
  true of the goal: record it promptly.
- One email per person per 24 hours is shared with the newsletter and welcome
  mail. Every customer message counts, a service one too. A customer message
  waits for the gap and is dropped if its window ends first. A newsletter issue
  does not wait: it skips anyone Mango wrote to in the 24 hours before.
- Pause and Stop hold what is waiting. Windows keep running, so a message held
  past its window is dropped and not sent later.
- Withdrawing a reason stops its flows for good. A changed mail provider holds
  them until the owner confirms the connection beside the reason.

## Draft for a signup source

1. Call `mango.newsletter.report` with `{"from":"2026-11-01","to":"2026-12-01","list":"newsletter"}`.
   In `signup_cohorts.rows`, choose the row for your source and confirmation
   method. For example, choose `Social` with `confirmation_link`. Use that
   row’s `audience_id`. The general `newsletter` ID selects the whole list.
2. Call `mango.audiences.list` with `{"audience_id":"<row ID>"}` alone.
   Check `preview.signup_cohort` and `preview.eligible_count`. This previews
   a new issue with the current sender and saves nothing.
3. Call `mango.issues.draft` with
   `{"subject":"Welcome","body_html":"<p>Thanks for joining.</p>","audience_id":"<row ID>"}`
   and a fresh `idempotency_key`. This sets the draft’s consent category to
   the selected list. For an existing draft, pass the campaign ID and the
   audience ID with a fresh key to change the audience without editing the letter.
4. Call `mango.issues.review` with `{"campaign_id":"<saved campaign ID>"}`.
   The saved `audience.signup_cohort` gives the list, source, confirmation
   method and exact UTC bounds. To reproduce the choice, pass this object
   as `signup_cohort` in place of `audience_id` in step 2 or 3. Passing both
   is refused. Content edits alone keep the selection.

A manager can also open the saved campaign review and read the audience
summary. To reproduce its count through the native API, take the revision’s
`inclusionRuleJson`, `exclusionRulesJson`, `messageCategory` and `senderName`
from `GET /api/campaigns/{id}/review`. Pass them with `campaignId` and
`"channels":["email"]` to `POST /api/campaign-authoring/audience`. This
returns counts without a member list.

Only the first required confirmation per address and list inside the window
determines the row. An open window stops at the report’s `coverage.through`.
Imported confirmations and unknown origins stay separate from known sources.
A null list cannot be selected. A row with no remaining evidence cannot be
newly selected. Saved drafts retain their conditions even if the cohort empties.

The draft stores conditions without addresses or member IDs. Review recomputes
eligibility for the draft’s sender and each current destination. Opt-outs,
suppressions and other exclusions can reduce the count. An erased signup
cannot qualify a new reader using the same address. No step approves or sends.

## Read or change the newsletter time zone

`mango.setup.status` with `setup:read` returns the setting as
`newsletter_time_zone`: `time_zone`, `chosen_by_owner` and, while nobody has
chosen, `ask_owner`. `mango.issues.review` gives it too, beside
`local_schedule`, which holds the issue's own `send_at`, `send_by` and the
`time_zone` they are in.

Call `mango.settings.time_zone` with `settings:write` and the zone the owner
named:

```json
{ "name": "mango.settings.time_zone",
  "arguments": { "time_zone": "Europe/Dublin", "idempotency_key": "zone-1" } }
```

Without `settings:write` the call returns HTTP 403 `insufficient_scope` and
names the missing scope. The setting stays readable through `setup:read`.

The change moves no letter. The answer gives `scheduled_letters_unchanged`,
`timed_drafts_unchanged` and `recurring_schedules_unchanged`, and a `note` to
pass on to the owner. Those letters, drafts and schedules keep their exact
moment and their own time zone. To retime a draft, pass `send_at` again: it is
read in the current zone. A draft with a `send_at` that still waits for policy
approval when the zone changes is refused as changed evidence, so propose it
again. A held `mango.issues.schedule` stays good: its card keeps the time and
zone it was asked with, and a yes schedules the letter for that same moment.

## Schedule a ready issue

Discover the tools with MCP `tools/list`. Send the following `tools/call`
parameters to the paired installation. For an existing draft, start with
review. For a new issue, choose an ID from `mango.audiences.list` with
`{}` or use the cohort above. This example explicitly selects the whole
newsletter list. Replace the proposed time with a local minute in the
[newsletter time zone](#read-or-change-the-newsletter-time-zone).

```json
{
  "name": "mango.issues.draft",
  "arguments": {
    "subject": "This week at the market",
    "preheader": "Winter harvest",
    "body_html": "<p>Blood oranges are in season.</p>",
    "audience_id": "newsletter",
    "send_at": "2027-06-08T09:00",
    "idempotency_key": "<draft-key>"
  }
}
```

Keep the save’s `campaign_id` and `receipt_id`. Call `mango.issues.review`
with `{"campaign_id":"<saved campaign ID>"}` and `campaigns:read`. To send
that proposal, find its ID in `draft_receipts` and check for `unchanged`.
If it is missing, superseded or unknown, verify the current draft against the
company brief and get clarification if the intended revision is unclear. An unchanged receipt identifies the saved
proposal. Readers may have joined or left since that save.

Check `ready_to_schedule`, `audience.selection_recorded`, the audience and
`eligible_recipients`. Verify `scheduled_at` and `send_by` in UTC. Whoever
still waits at `send_by` gets no letter. Without a `send_by` of your own it is
the end of the send day. `sending_time` says how long this issue takes and gives
a `feasible_send_by`. With the company's mail relay it also says how many
readers confirmed a subscription, how many did not and how many Mango does not
know yet. The blocker `company-mail.pace`, or `schedule.pace` with the
company's own SendGrid or Resend account, means that the window is too short:
tell the owner, and with their yes save the draft again with the same `send_at`
and that `send_by`. Mango never moves the time itself. The count assumes that
no other mail leaves meanwhile and that Mango keeps running: it leaves half an
hour to an hour and a half to spare. With SendGrid or Resend it knows Mango's
own pace only. The account can have limits for an hour or a day, so ask the
owner about them. When another issue waits near this one, the advisory
`schedule.overlap` says how many would get both and which times keep the two
apart. A reader who got one issue less than 24 hours before is left out of the
next for good. The advisory `schedule.series` says the same of a welcome
series: how many readers of this issue it writes to around that time. A
customer flow does not know its later messages yet, so while one is live its
readers can miss the issue without this advisory.
Tell the owner before they say yes. Saving
and reviewing leave the draft unsent. For one fixed-time email, copy the
following values from the review, using `audience.id` for `audience_id`
and the actual numeric `saved_at` in milliseconds. Choose a fresh key for
this commitment.

```json
{
  "name": "mango.issues.schedule",
  "arguments": {
    "campaign_id": "<campaign_id>",
    "revision_id": "<revision_id>",
    "saved_at": 1812412800000,
    "audience_id": "<audience.id>",
    "review_digest": "<review_digest>",
    "idempotency_key": "<schedule-key>"
  }
}
```

The digest binds the saved content, rules, timing, tracking settings and eligible readers.
Check `tracking_enabled` for clicks and `open_tracking_enabled` for open estimates.
An edit or a different set of readers, even at the same count, requires
another review. So a reader who joins or leaves while a request waits voids
its yes, and the answer is `approval_evidence_changed`. Ask for the yes when
the owner has time for it, then review and ask again if that happens. The
owner can also press **Approve & schedule** on the review page. Never widen a failed selection to the whole list. A time
already due can dispatch immediately within its send window.

`sender_check` in the draft, review and schedule answers gives the same end
date as `mango.setup.status`. Its `warning` is null, or says that the issue
can go out after the owner's sender check ends. Scheduling is still allowed.
The issue is then scheduled, and it is not sent unless an owner renews the
check before the send window closes. Pass the warning and its link to the
owner. Each moment in it is given in UTC and in the newsletter's time zone.
`mango.flows.preview` and `mango.flows.activate` answer the same way for a
flow.

The adopted policy decides all three effects together. The sign-off is a
`commitment` on that revision (zero USD contract value for an ordinary
issue). `external` counts the eligible email recipients with a known
relationship. `live` covers one schedule for `email:<campaign_id>`.
Per-call and daily rules apply to the whole request at admission. A queue
retry uses the same commitment. This path uses the existing sending
connection and makes no purchase or change of plan. It cannot price
metered purchases. The shared door does not enforce provider spend caps,
so a policy with `spend.caps` blocks scheduling here. Leave sponsored
issues, proposals, multiple steps and a native second-person
approval requirement on the Decision Desk.

- An autonomous decision can schedule without an operator session. Check
  `scheduled` and `operation_id`. A result with `scheduled: false` and
  `state: "held"` leaves the draft unscheduled. Read `blockers` and `next`.
- `input_required` means this request awaits a person at `/agents`.
  Wait. Approval can start scheduling immediately after fresh checks.
  A decline or expiry closes the request. Leave it closed.
- A review decision can schedule with `delivery: "awaiting_review"`. The
  queue waits for the reviewer to mark it reviewed at `/agents`. A flag
  keeps the hold. Pause, Business Stop, a revoked agent or consent, loss
  of the sponsor's authority, and an expired or changed policy prevent
  further handoffs. An unchanged policy can be renewed. An expired send
  window is never extended.

## Ask for more time

Read `mango.newsletter.report` with `campaign_id`. If
`still_open.send_by_too_early` appears, tell the owner `would_miss`.
Zero means the minute job has stopped while there may still be time.
If `feasible_send_by` is null, no extension is offered. Give the owner
`page_url` to check the outcomes. Only when you scheduled that issue
yourself and the report gives `ask_for_more_time`, call `mango.issues.schedule` with
`campaigns:send`, exactly those arguments and a fresh `idempotency_key`:

```json
{
  "name": "mango.issues.schedule",
  "arguments": {
    "campaign_id": "<campaign_id>",
    "revision_id": "<revision_id>",
    "saved_at": 1812412800000,
    "audience_id": "<audience_id>",
    "review_digest": "<review_digest>",
    "send_by": "2027-06-08T01:00:00.000Z",
    "idempotency_key": "<more-time-key>"
  }
}
```

The same scope, policy and approval apply as for scheduling. A lasting yes to
scheduling does not cover it: more time has a first yes of its own. When
`says` names readers who also wait for another letter, tell the owner that
they can lose that one. `external` counts the whole approved list again,
also toward a daily limit.

`still_open.copies_waiting` counts queued copies, even for readers who left
while the letter waited. The warning’s `send_by_too_early.copies_waiting`
leaves out readers who withdrew after approval, even if they signed up
again. Their new yes applies to future approvals in Mango.
A [confirmed move](#i-have-a-new-address) can still count for the same reader. A pending
move leaves the old address in force. An earlier attempt, a stop or a bounce
can prevent a copy from following a move.

The warning can include copies already too late to save. The approval card
counts just those whose own deadline is still open and would move when you
ask. The old time holds until approval. Mango checks again when the decision
runs. Only the remaining copies get more time. If none remain, the request
fails. The owner can check each deadline in **Recipients by outcome**.

With `more_time: true`, `copies` counts deadlines moved to `send_by` at that
decision. Older receipts can include copies for readers who had already
left. Mango checks permission again at dispatch. No second copy goes out.
After a lost reply, [collect the original receipt](#collect-an-approved-result)
as the same agent with the same arguments and key. If you cannot, ask the
owner to check Activity and the letter’s schedule. A missing warning alone
cannot confirm a change. Use the report for current outcomes. Never retry
an unclear handoff or revive a copy past its deadline.

- With a proposed time but no `ask_for_more_time`, give the owner `page_url`
  to decide. That is the way for issues that the owner, another
  agent or `mango.issues.delegate` scheduled.
- `more_time: false` with `needs_owner_yes` means that company policy wants a
  review for this call. Give the owner `page_url`.
- When `says` tells you that the minute job has not run, more time alone does
  not help. The owner has to look at the installation.

## Collect an approved result

A held request waits as long as the company policy gives that approval, for
example 30 days, however soon the credential that asked expires. The deadline
is `expires_at` in the request's `com.runeditrun/approval`. Under any current
access for the same agent, the exact same tool, arguments and key find the same
request while it waits, then its one receipt. The yes is decided again under
the policy in force at that moment, so a policy that now forbids the act stops
it. Nothing runs after a no, Pause, Business Stop, unpairing, or revocation of
the asking credential, agent or consent. An initial scheduling approval covers the saved
revision and the exact eligible readers shown. If they change while it waits,
the yes answers `approval_evidence_changed` and you ask again. When the letter
holds products from the shop, the person sees them at `/agents` as readers would
get them now, with the time they were read, what is left out and why. Names,
prices and stock are read again for each email as it is sent. The yes covers the
chosen products and not their price, so a new price does not void it. You are not
given these values. A yes after the send window has closed, or after the owner's
sender check has ended, sends nothing. When that check ends before the work is
done, the held answer says so in its message and in
`_meta["com.run-mango/sender-check"]`, and the person reads it above the buttons
at `/agents`. After such a late yes the collected
answer has `scheduled: false`, or `activated: false` for a flow. `next` says
that nothing was sent, why, and where an owner renews the check. After the
renewal, review again and ask with a new `idempotency_key`. A renewal while a
request waits does not void the yes, nor does a new newsletter time zone while
a schedule request waits. The owner's Today keeps showing it as waiting.

Wait for the named person to decide at the supplied link. Approval can start
the tool immediately. To collect the result under current access, use a new
JSON-RPC ID with the exact tool and arguments. For a change keep the original
`idempotency_key`. For a read pass the original `requestState` alongside
`arguments`. Keep both private. A successful approved call returns
`_meta["com.runeditrun/receipt"]`. Match its `approval_id` and `decision_id`
to the request. The retry has its own decision. Report data is read afresh,
so the count can change while the receipt stays the same.

Pending and refused responses withhold report values and receipts. Do not
infer an earlier effect from a refusal. Stop on withdrawal, Pause or Stop.
Ask the owner to reconcile expired, unbound, executing or uncertain work
in Activity and the native record. Never start another change to obtain a
receipt. A successful tool result can still describe a hold or no change.

## Take back a lasting yes

**Goes out without asking you** at `/agents` lists the kinds of mail the owner
said a lasting yes to. **Take back** ends one from then on, also when an
earlier approval of that kind finishes later. It ends the permission for the
next one. It does not undo what was approved with it.

What the next one of that kind does is up to the company policy in force:

| What the policy says about sending outside the company (`external`) | The next one |
| --- | --- |
| No rule names it | Asks the owner, unless they gave a newer lasting yes |
| **Ask first** | Asks whom the rule names, each time |
| **Block** | Is refused, and nobody is asked |
| **Allow** | Goes out without asking, whatever was taken back |
| **Allow, then review** | Is scheduled without asking, whatever was taken back. It waits for the reviewer's mark, unless the owner [allowed review afterwards](#delegate-a-subject-test-or-allow-retrospective-review) |

A narrower rule, for one agent or specialist or up to a limit, wins over the
general rule where it fits, also when it is the looser one. Rules for the other effects of a call count too, such as
`commitment` and `live`, and the strictest effect decides. Limits still apply.
Read `authority` in `mango.issues.review` or `mango.flows.preview` before you
act. To be asked for the first of each kind again, the owner removes the rule
that names `external`. **Allow** does not do that.

**Mail that is already scheduled goes on.** A take-back stops no scheduled
issue and no running series or customer flow. Cancel the issue with
[`mango.issues.cancel`](#stop-or-undo-queued-work) or in the campaign. Pause or
retire the series with `mango.flows.pause` or under Flows. A request the owner
had already approved when they took the yes back still goes out, once. Nothing
recalls mail the provider already has.

**A new policy holds it.** When the company adopts a changed policy, everything
agents scheduled under the old one waits, also mail the owner wants, and pages
they published close. Renewing the same policy holds nothing. Held is not
cancelled, and going back to the old rules does not release it. The deadlines
do not move:

- An issue that is still held at its `send_by` is never sent. To send it, cancel
  it, draft it again and ask under the new policy.
- A series keeps its end date. A message whose window passes is dropped, and in
  a welcome series that ends the path of its reader. To go on, pause the series,
  preview the same revision and activate it again.

So list the scheduled issues and the running flows before the owner changes the
policy. To hold everything for a while without a new policy, the owner uses
**Pause agents**. What waits goes on afterwards if its time has not passed.

## Resolve a missing schedule reply

**First attempt refused before execution.** Report the block and stop.
That attempt made no commitment. A refusal describes only this attempt.

**Earlier reply missing.** Keep the original tool, key, exact arguments,
campaign and revision IDs, and any decision or receipt. Current policy
can deny collection even with the same identity. The first schedule may
already count against the daily cap. When the door can verify the completed
operation and its charge under the same policy revision, collection excludes
only that charge from the limit check. For example, with one place per day,
the original key can return the same schedule and review while a second
schedule stays blocked. Collection frees no places and releases no hold.
A refusal, including `approval_required`
without a pending link or `review_required`, settles no earlier outcome.
Never repeat the write, change keys, switch tools, raise limits or seek
more access to find out. Reserve fresh keys for separately authorized work.

1. With existing `reports:read`, call `mango.newsletter.report` with
   `{"campaign_id":"market","history_only":true,"revision_limit":1}`.
   For `next_before_version: 2`, use
   `{"campaign_id":"market","history_only":true,"revision_limit":1,"before_version":2}`.
   Match the original `revision_id` through the last page. Read
   `{"campaign_id":"market"}` for current state. Four queued and zero
   accepted or delivered can mean one schedule used all four places.
   A replacement can leave four `replacement_skips` on the old revision.
   Cancellation of the active one cannot recall prior handoffs.
2. For `mango.issues.delegate`, keep the original `delegation_id` too.
   Two sample readers plus two in the remainder use four places together.
   Check both groups. Scheduling establishes no acceptance or delivery.
   Provider acceptance alone cannot establish delivery.
3. Ask the owner to match the exact request, actor, time and revision in
   Activity, the [decision queues](#find-older-approvals-and-reviews) and
   the native campaign’s schedule and results. A repeated request records
   another attempt. An executed approval means the tool returned a result,
   which can include a hold. Neither proves receipt by the caller.
   A first refusal with a confirmed draft and no approval or scheduled work
   differs from a missing history row alone. Leave gaps unresolved.
   If access is missing, withdrawn, paused or stopped, stop agent calls
   and use owner evidence only. Keep all holds in place.

## Find older approvals and reviews

Sign in as the Mango owner and open `/agents`. Use **Older approvals** or
**Older reviews** even when a page is empty. Each link moves just that
queue. **Newest approvals** and **Newest reviews** return that queue to the
top. New arrivals appear there. Open the exact pending approval to check
the summary and approve or decline it. Mark an open or flagged review
directly on the dashboard. Visibility alone does not authorize a decision.

Each queue checks up to 200 stored entries at a time, newest first. Two
empty pages can mean 400 entries for other people. Continue while an Older
link is available. The dashboard keeps the two positions in `approvalsAfter`
and `reviewsAfter`.

For a signed-in client, start at `GET /agents/api/approvals` or
`GET /agents/api/reviews`. The arrays include visible history. Follow
each endpoint’s own relative `Link` with `rel="next"` on the same origin
until that header is absent, even when the array is empty. The single
`after` value excludes the last position scanned. Use the supplied link
unchanged. Invalid or repeated cursors return HTTP 400. Each request
checks current access. Approval still requires the exact saved `revision`
and `summary_sha256`. A cursor cannot extend the approval deadline.

## Propose a subject test

Check that `tools/list` shows `subject_test` on `mango.issues.draft`.
Older Workers can ignore that argument and save an ordinary issue. Use
`campaigns:write` to draft and `campaigns:read` to review. Drafting needs
no delegation and reserves no readers. Choose tracking explicitly.

Choose 2–8 distinct, single-line subjects without merge tags (250 characters
each at most). Set the sample share (1–99%) and duration (1–43,200 minutes)
as whole numbers. Choose a minimum click rate above zero and at most 100%.
`defaultVariant` counts from zero. Here the manager chooses the second line
as fallback and explicitly enables click tracking. Use an authorized link,
audience and local time in place of these examples.

```json
{
  "name": "mango.issues.draft",
  "arguments": {
    "subject": "Market news",
    "body_html": "<p>Visit the <a href=\"https://shop.example.test/market\">market</a>.</p>",
    "tracking_enabled": true,
    "audience_id": "newsletter",
    "send_at": "2027-06-08T10:00",
    "subject_test": {
      "subjects": ["Orange harvest", "Saturday market"],
      "audiencePercent": 10, "durationMinutes": 60,
      "minimumClickPercent": 2.5, "defaultVariant": 1
    },
    "idempotency_key": "<draft-key>"
  }
}
```

```json
{"name":"mango.issues.review","arguments":{"campaign_id":"<saved ID>"}}
```

`sample` rounds the chosen share of eligible email readers down.
`remainder` counts everyone else eligible. Each line needs at least one
reader. With seven eligible readers, 10% gives zero sampled and seven
remaining. Review blocks the test. `minimum_eligible` is 20 at that share.
If the manager chooses 50%, replace the whole test.

```json
{
  "name": "mango.issues.draft",
  "arguments": {
    "campaign_id": "<saved ID>",
    "subject_test": {
      "subjects": ["Orange harvest", "Saturday market"],
      "audiencePercent": 50, "durationMinutes": 60,
      "minimumClickPercent": 2.5, "defaultVariant": 1
    },
    "idempotency_key": "<edit-key>"
  }
}
```

Review again. Three readers would split across the two subjects and four
would wait. Null counts mean unknown. `audience_sufficient` checks capacity
only. Match the latest `receipt_id` to an `unchanged` entry in `draft_receipts`.
Check the subjects, tracking, one fixed email step, trackable link and blockers.

The clock starts at approval or the scheduled time, whichever comes later.
`cutoff_if_approved_now` must fall before `send_by`. Each subject’s rate is
the share of accepted sample recipients with at least one tracked,
non-automated click before cutoff. A unique leader meeting the minimum wins.
Mango uses `default_subject` on a tie, a missed minimum or a subject with
no handoffs.

Omitting `subject_test` preserves it, including on content or audience-only
edits. Change the test separately from an audience-only edit. Removing
the test leaves the ordinary subject and tracking choice intact.

```json
{"name":"mango.issues.draft","arguments":{"campaign_id":"<saved ID>","subject_test":null,"idempotency_key":"<remove-key>"}}
```

Verify removal and the ordinary subject before any commitment. After every
edit use fresh review evidence. Never schedule an ordinary send to work
around a blocked test.

## Delegate a subject test or allow retrospective review

In **Settings → Operators → Delegated email scheduling** the paired
Business owner can independently allow fixed-time subject tests and
retrospective review. Both start off. Request the separate
`campaigns:delegate` grant for `mango.issues.delegate`. Ordinary
`mango.issues.schedule` still requires `campaigns:send`, refuses tests and
holds every review until marked. Changing a setting never releases an old hold.

1. Save an explicit audience and one fixed email time. For a test,
   [check the saved proposal](#propose-a-subject-test) with
   `mango.issues.review`. Confirm the exact subject order and fallback.
2. Check `ready_to_schedule` for draft and policy eligibility and
   `authority.scope_present` for the current credential. A preview
   reserves nothing. `can_request_now` combines scope and readiness.
   Check `pending_approvals` for this agent and revision and wait for any
   outstanding decision. `matching_digest` counts those with the same digest.
   A delegated review must name a reviewer who can act at Mango’s owner
   door, such as the sponsor. Check `authority.disposition`, `review_mode` and
   `required_scope`. Business limits cover the sample and remainder together.
   `first_yes: true` means that the policy allows the send and the owner is
   still asked first, because they gave no lasting yes to this kind of mail.
   `disposition` is then `approval`.
   The call rechecks the decision, including concurrent use of the daily limit.
3. When `authority.tool` is `mango.issues.delegate`, use that name in
   the schedule example above and include the returned `delegation_id`
   alongside the same five review fields and a fresh idempotency key.
   No argument chooses a review mode. Approval still requires a person
   before scheduling. The native two-person rule still blocks agent scheduling.
4. For a review decision, `pre_send` waits for a mark and `retrospective`
   queues immediately. Open the review at `/agents` to mark, flag or undo.
   A flag stops remaining work. Undo can cancel an untouched revision.
   After handoff starts, use the campaign to cancel remaining sends.
   Already accepted messages cannot be recalled.

## Check an older send without contacting anyone

Use only `mango.newsletter.report` with `reports:read`. Find the issue ID
as above, then call `{"campaign_id":"<issue ID>","history_only":true}`.
This reads retained records without looking up contacts or calling a
provider. Omit `history_only` for the usual report plus the same history.

1. Match `revision_id` in `revision_history.rows`. If `next_before_version`
   is 7, call `{"campaign_id":"<issue ID>","history_only":true,"before_version":7}`.
   Repeat until null. Pages contain up to five revisions by default.
   Set `revision_limit` from 1 to 10. Issue offsets and signup filters
   do not affect history. Pages are live, so reread for late events.
2. Check `attempted` first. A replaced schedule can have 100 recipient
   steps, 100 `replacement_skips` and no recorded attempt. A cancelled
   test can have two attempted sample steps and 98 `cancellation_skips`
   in the remainder. Compare `subject_test.sample`, its zero-based
   `variants` and `remainder`. The selected variant stays frozen at the
   recorded decision. Late evidence can change the counts.
3. Check `handoff_unknown` and `outcome_unconfirmed` with the owner.
   An ID-less 202 counts in both `accepted` and `handoff_unknown`.
   Only `delivered` confirms delivery. It can precede recorded acceptance.
   Never use these totals to infer consent, retry safety or whether a
   particular reader received an issue.

History runs newest version first over email revisions with an approval
or retained recipient steps. An unscheduled draft alone has no row.
`active` marks the current revision even after cancellation. `recipients`
counts retained email recipient steps including skips. Two steps for one
reader count twice, even with zero subscribers today. `attempted` counts
steps with an attempt counter or start time. `attempts` sums stored
counters including retries. `handed_off` counts recorded handoff timestamps.
`outcome_unconfirmed` is the subset of failures whose lookup window expired.
Skips can follow a refused attempt. Complaints, suppressions, unsubscribes
and clicks can overlap transport outcomes. Do not sum these counts.

UTC times describe stored approvals, scheduled steps, dispatch starts,
attempts and outcomes. Scheduling and starting a dispatch prove no
provider attempt. A refusal can clear the handoff start. Provider times
can predate receipt of the event. Missing times stay null. `clicked`
counts steps with a retained non-automated click. Its coverage can be
`tracking_off`, `erased` or `retained_only`. Erasure can remove clicks
while anonymous transport outcomes remain. Older records can be incomplete.
Zero means none recorded. A missing revision leaves its outcome unknown.

## Reconcile a merged deletion

A Manager can record a privacy request. Ask the native Owner or Admin to
finish the original deletion using its receipt and the installation’s `OPERATIONS.md`.
If reports are blocked, wait for that receipt. With existing `reports:read`,
call `mango.newsletter.report` with `{"campaign_id":"C"}` and then
`{"campaign_id":"C","history_only":true}`. Substitute the saved campaign
ID and match revision R. Compare its history with the operator’s recipient
report at `GET /api/campaigns/C/recipients?revisionId=R`.

For two readers accepted on one step before merging, one delivered and
one bounced, expect two anonymous rows, two acceptances, two distinct
accepted readers, one delivery and one bounce. Count each step once.
A second step for the same reader can add an acceptance without adding
another reader. Late evidence can still settle other readers. Never join
anonymous rows back to a person. Missing identity or an empty current
search leaves past membership unknown. Neither proves absence or permission
to contact someone. Use [first checks](#check-a-scheduled-issue) for
recorded decisions only. Never repeat a schedule to investigate.

If an older Worker already erased the link between accepted steps,
`accepted_recipients` can be null. Keep distinct readers unknown, even
when the acceptance count is exact. On return to .29 disregard its numeric
reader total for such revisions. Never reconstruct the missing link.

## Check a scheduled issue

Use `mango.newsletter.report` with existing `reports:read` access. This is
a read. Never repeat a schedule to find out what happened.

1. **Find the campaign.** If you lack its ID, start with `{}`. Follow
   `next_offset` as `offset` until null. The list can move and names can
   repeat. The newest row may be a draft. On the owner's
   [campaign page](./delivery-reports.md#pick-up-an-interrupted-issue),
   the address ends in `/app/campaigns/<campaign ID>`. **Saved revision**
   is the version number within that campaign.
2. **Match the revision.** Call `{"campaign_id":"<saved campaign ID>"}`.
   Match `issues[0].campaign_id` and `issues[0].results.revision_id` to the approval.
   In `revision_history.rows`, `version` connects the number to its `revision_id`.
   If the active revision changed or results are missing, [find the original
   in revision history](#check-an-older-send-without-contacting-anyone).
   Keep the active issue's state and `still_open` with that revision alone.
   If you cannot match both IDs, leave the outcome unknown and ask the owner.
3. **Check the read.** List, queue, results and history can observe different
   moments. If the same counts disagree, read that campaign again now and
   match the revision again. Never combine the readings. Take a persistent
   discrepancy to the owner.

### Leave a handover

Save both IDs, when you read them, the current `state`, the confirmed
`delivered` count, any uncertainty and the next check. **Keep a
`dispatching` issue open**, even with an empty queue. `rest_finished`
only says no copies are waiting or leaving and no text messages remain
open. A completed or cancelled issue can still need an evidence check.

Read `still_open.look_again_at`. If it gives a time, revisit this revision
then. **Null ends timed polling only.** Later evidence can change the
report. Check `unknown_can_change` for the copies in `copies_unknown`.

| Value | Next observation |
| --- | --- |
| `until_unknown_settles_by` | Mango looks for evidence until `unknown_settles_by`. Use `look_again_at` for your next read. Check for an unconfirmed failure after expiry. |
| `only_on_provider_report` | There is no deadline. Read again on matching provider evidence, such as a late signed delivery event. |
| `when_mail_account_is_restored` | Leave the connection to the owner. Read again if they confirm the original account is back or new evidence arrives. |
| `no` | Expect no later answer to that lost relay reply. Stop checking for that reply and report it as unknown. |
| `null` | No open unknown copy is counted. Still check delivery, failure reasons and handoff coverage below. |

At the next visit, match both IDs again and replace the earlier reading
with the new one. Close a completed issue's review once the results agree
and any uncertainty or gaps have been reviewed with the owner. Record
anything still unknown. Never mark an active issue complete yourself.

For example, a report can show three copies, two confirmed deliveries
and one unclear handoff. A later read of the same revision can show three
deliveries and only two recorded acceptances. Report three deliveries.
The third delivery can precede its acceptance record. If the issue now
says `completed` and the evidence is complete, close this check. A
changed count alone never calls for another send.

### Read the counts

The revision's `signup_cohort` gives the saved source, list, confirmation
method and half-open UTC window. A null value means Mango could not verify
a saved cohort selection. The report’s separate `signup_cohorts` section
still spans campaigns. Its filters never change the issue’s scope.

- Check the current campaign `state` after reopening. The
  original receipt describes the commitment. Only the report gives
  current results. `queued` includes `held` steps awaiting authority,
  paused or with a recorded problem. Follow `authority_hold` at `/agents`
  when present. The campaign page then says that an agent scheduled the
  issue and its permission to send or the review is missing.
  `cancellation_skips` is the subset of `skipped` stopped
  by cancellation. For example, two cancellations and one opt-out at
  dispatch give three skips and two cancellation skips. `expired_unsent`
  appears when messages passed their send-by time and were never sent,
  also when the campaign reads `completed`. Tell the owner, and give them
  `unsent_readers_url`, the page that names those readers to signed-in staff.
  You get no addresses.
- `failure_reasons` and `skip_reasons` say why, as `code`, `count` and
  `says`. Their counts add up to `failed` and `skipped`. The words are
  Mango's own, never the provider's text. Everything about a reader, such as
  a stop, a pause or a recent other issue, counts as `reader_left_out`.
  `mango.issues.eligibility` tells some of these apart, in counts, with its
  own scope. `other` and `not_recorded` stay unknown.
  - Two failures might include one `provider_refused` and one
    `outcome_unconfirmed`. The latter also appears in
    `results.outcome_unconfirmed`. That is still two failures, with one
    recorded refusal. Expiry ended the lookup. The other copy may have
    arrived, even with zero `copies_unknown`. Tell the owner, give them
    `uncertain_readers_url` when present and revisit on matching evidence.
    Do not resend.
- `still_open.copies_waiting` counts queued email copies.
  `copies_leaving` and `copies_unknown` split `handoff_unknown` into
  handoffs in progress and unclear replies. `waiting_on` names any holds.
  `look_again_at` can reflect pace, a hold, an active handoff, a lookup or
  the send window. `says` also names copies that missed their deadline.
  - Check `still_open.outcomes_complete` even when nothing is due and
    `copies_unknown` is zero. `outcome_gaps` counts email copies whose
    attempt count differs from the number of retained provider results.
    A recorded unknown counts as a result. Complete coverage also requires
    every approved copy. Older approvals can lack that evidence even with
    zero gaps. If the field is absent, leave coverage unknown.
    Erasure can leave an attempt with no result. Keep confirmed
    deliveries even when handoff evidence is missing. A gap adds no
    recipients or failures.
    If coverage is incomplete, check the original provider's records
    with the owner. Where delivery is uncertain, the copy may have arrived.
    Leave missing facts unknown, keep erased readers anonymous and never
    resend to find out.
  - `send_by_too_early` appears when the waiting copies cannot all leave before
    their send-by time, counted from now. Mango can have stood still, or the
    mail service takes fewer letters than expected. It gives `copies_waiting`,
    `would_miss`, `send_by` and `feasible_send_by` in UTC. Act on it at once,
    see [Ask for more time](#ask-for-more-time). Without a new yes nothing
    leaves after `send_by`. With `would_miss` 0 everybody could still be
    reached, but the minute job has stopped, nothing of this letter has left
    for 15 minutes, and nobody knows for how long. It then offers two days
    more, so ask the owner while there is time.
  - `minute_job_last_ran` appears when copies wait and Mango’s minute job
    stands still, also while there is still time for everybody. An issue that
    has begun can go on by itself for a while. Others may not start. Tell the
    owner then, and whoever put Mango online.
  - For `copies_unknown`, tell the owner how many outcomes remain unknown.
    A copy may have arrived. Never count it as a delivery or refusal.
    Do not resend.
- `recipients` counts scheduled email recipient steps, including skips.
  `accepted` counts steps with recorded provider acceptance timestamps.
  `accepted_recipients` counts their distinct frozen recipients across steps.
  Only `delivered` confirms delivery. A signed SendGrid `delivered` event
  can arrive before `processed`. Until acceptance is recorded, that step
  counts in `delivered_without_recorded_acceptance`. A later `processed`
  adds acceptance without undoing delivery. Repeated events count once.
- `unresolved` counts accepted steps whose current outcome is neither
  delivery, bounce nor failure. It can stay positive even when
  `copies_unknown` is zero. Check the same revision if matching evidence
  arrives. A recorded acceptance alone gives no delivery credit.
- `handoff_unknown` needs reconciliation. A lost response can leave no
  acceptance record. A SendGrid 202 records acceptance.
  Without a message ID Mango cannot confirm which provider message to
  follow, so the handoff stays uncertain. That step counts in `accepted`,
  `unresolved` and `handoff_unknown`. `accepted_handoff_unknown` shows
  the overlap. Never add these totals or infer resend safety from them.
  Zero recorded acceptances or `click_coverage` of `no_acceptance` can
  reflect missing evidence. Ask the owner to check signed events and
  provider Activity where available. Leave unconfirmed outcomes uncertain.
- For eligibility today, use `campaigns:read` and call `mango.audiences.list`
  with `{"audience_id":"<results.audience_id>"}` if the cohort still exists.
- `review_state` can stay open after dispatch. Check `review_mode` and
  `authority_hold` before concluding that a mark is needed. For tests,
  `subject_test.waiting_for_winner` counts queued remainder rows that still
  need a decision. This can overlap a hold. The cutoff runs from the later
  of approval and scheduled time. Holds never extend it. Compare current
  `variants` and `remainder` counts with the frozen `decision` once present.
  Its zero-based variant, reason and sample counts explain the winning
  non-automated click rate or the default for ties, missing handoffs or
  a missed threshold. Late clicks can change current counts only.
  The sample groups and remainder use the same acceptance, uncertainty,
  delivery and cancellation counts as the issue. They partition its
  recipients. Never add them to the issue totals. The frozen decision
  counts handoff evidence available by the cutoff. Late signed facts
  can change a group’s recorded acceptance without changing the winner.
- Read `cannot_say` first. It names each count that stays 0 because nobody
  measured it: arrivals and bounces with Run Edit Run's mail, clicks when
  the issue went out without counting them, and sales when Mango never received
  an order or another goal. Tell the owner that these are unknown, never that
  nothing bounced, nobody clicked or nobody bought.
- Compare `delivered`, `bounced` and `unresolved` with `unique_clickers`
  and the human clicks by link position. `unsubscribes` counts message-linked
  opt-outs. A reader can click and unsubscribe. Late evidence can change
  these totals. An unrelated change in eligibility proves neither outcome.
- `click_rate` divides recipient steps with a non-automated click by
  `recipients`. Check `click_coverage` before comparing rates. The rate is
  null without full acceptance, enabled tracking, an authored link and
  evidence of delivery or a human click. Erasure removes a reader’s clicks
  and keeps only anonymous delivery outcomes. `click_coverage` is then
  `erased`, `erased_recipients` counts those steps, and `click_rate` leaves
  them out of both sides: 71 clicks from 550 recipients with one erased is
  71 of 549. State the erased number beside the rate. A zero click count
  describes only the evidence still held.

On the campaign’s schedule and results page the owner can open **Email
eligibility** for that revision. Compare the eligible count at approval
with each step’s recorded decisions. **Eligible at dispatch** includes
readers whose handoff passed the checks even when the provider refused
the message. **Provider acceptances recorded** counts only acceptance
evidence. For example, if four qualified at approval, one left the segment,
one opted out and one send failed, two can qualify at dispatch with just
one acceptance. Missing decisions leave the total **Unknown**, including
after cancellation.

With separate `reports:eligibility` access call `mango.issues.eligibility`
with `{"campaign_id":"<campaign ID>","revision_id":"<revision ID>"}`.
The native owner view and `evidence` use the same counts. Check `atApproval`
and each step’s `checked`, `observed`, `unknown`, `atDispatch` and
`recordedAcceptances`. The first check stays recorded even if the provider
refuses and cancellation stops a retry. A step stopped before its first
check remains unknown. `pending` counts queued or uncertain steps, including
an uncertain 202 with recorded acceptance. A null comparison means no
approved email evidence for those IDs. Keep partial observations separate.
Historical gaps stay unknown. No recipient lookup or identity is available
through this tool.

## Review a held newsletter alongside welcome mail

Keep the newsletter on hold while checking two separate questions.
For example, the proposed minute for A is 10:00:00 through just before
10:01:00 UTC on 22 December 2026.

1. [Compare the approved revision](#compare-competing-newsletters) under
   `reports:comparison`. Suppose three sample copies have recorded
   acceptance and three remainder copies have no first check and no
   attempts. Record that distinction. The remainder's eligibility is
   unknown. These totals cannot place A in either group.
2. [Check A's welcome timing](#check-one-reader-against-a-welcome-step)
   under `welcome:read` using A’s original position and `welcome_ref`. A live queued copy due
   at 10:00:15Z overlaps the plan. At 10:01:15Z that copy falls outside
   the minute, even if the aggregate totals match. A projection alone
   leaves the recorded schedule unknown.
3. Give the owner both findings separately. Keep each answer's UTC
   `as_of`, the decision time and the original copy context private.
   There is no common snapshot or reader lookup across the two answers.
   Never save a reference as a reader identifier. Keep transport
   observations separate and append later evidence without rewriting
   the earlier decision. If a read closes or history is missing, say
   which question remains unanswered.

Check imported mail separately. In two simulated histories, each with
one recent clicker, Mango's native frequency check missed a mailing
imported from another system that went out six hours earlier. The same
count can hide opposite answers for A. For example, B clicked in both
histories, but only the first campaign also went to A. A never clicked,
so the click report misses that overlap.

Before deciding, ask the owner for a private record of the original
campaign, the recipient of each copy, its channel, occurrence time with
time zone and disposition. Verify that the record covers the full
interval through the decision, including recipients who never opened
or clicked. Keep this evidence separate from both reads. If any of
that evidence is missing, mark overlap unknown and **hold the
competing touch**. Neither
eligibility nor engagement clears the hold.

Neither answer authorizes release. Eligibility, clicks, opens and public
202 responses establish neither permission nor delivery. Reconcile lost
responses before any separate decision about sending.

## Show the owner what you would have sent

Before a company turns sending on, its owner reads **Switch on** in Mango. The
page puts what you would have sent beside what went out, for the last 7 to 90
days. Recording and loading work with sending off. They send nothing, enrol
nobody and change no consent, segment, approval or schedule.

1. Record each issue you would have sent with `mango.switchon.record` and
   `campaigns:write`. Give your own `ref`, `send_at`, `subject`, `words` and an
   `audience_id` from `mango.audiences.list`, or a `campaign_id` to use a saved
   draft. The same `ref` replaces your earlier record. Mango counts the people
   its approval check would allow now, apart from its 24-hour frequency limit,
   not on the past date.
2. Record welcome mail with `signed_up_from`, `signed_up_to` and `delay_hours`.
   Mango finds who first confirmed the newsletter in that time.
3. Load what the company's own scripts sent with `mango.switchon.load`, one row
   per message to one person. Set `complete` only when the rows are every
   message sent outside Mango between `from` and `to`. Fix the rows returned in
   `bad`, load them again and take back the old load with `remove_load_id`.
   Load one send of more than 5,000 people in parts with the same `from` and
   `to`, and set `complete` on the last part only.
4. Record what a customer flow would have sent, one record for each day and
   message, each with its own `ref`. Give `send_at`, `subject`, `words`,
   `audience` and your own number in `people`. `who.first_messages_by_day` in
   `mango.flows.preview` gives first messages from the preview on. Do not pass
   the flow message's `campaign_id`. Mango cannot compare these person by
   person, so their overlap stays `unknown`.
5. List what you need from the owner in `needs_from_owner`.
6. Read both sides with `mango.switchon.read` and `campaigns:read`. Look at
   `collision` on each proposal. Move it, change its subject or drop it by
   recording its `ref` again, and read again before the owner looks.

When the owner asks what would have happened last month if Mango had done this,
call `mango.switchon.read` with `from` and `to`, up to 90 days back. It changes
nothing and reaches nobody. Beside the detail it returns the answer to give:

| Field | Meaning |
| --- | --- |
| `basis`, `period`, `ran_at` | Always `replay`, the UTC period compared, and when it was read |
| `cases` | The messages you recorded, and the script sends with none of yours within a day |
| `headline` | One sentence for the owner |
| `measures` | Each has a `label`, `old` for what went out, `new` for Mango, and `better` |
| `examples` | Up to 12 cases, collisions first, with the largest script sends you recorded nothing for |
| `not_compared` | What this cannot show. Pass it on in full |
| `url` | The owner's page, opened on days that cover the period |

`better` is null unless the records show it. It is `old` where your scripts
wrote and nothing recorded for Mango would have. `unknown` is never zero. A null
side has nothing to compare. A script's subject lines can hold a person's name,
so a case goes by its campaign or its script. The count of people who opted out
or never agreed is for the whole list, as of now. With nothing recorded for the
period, `headline` says so. Record your messages first, then read again.

A collision is another message to the same person within 24 hours, or with the
same subject within 30 days. `collision.state` follows the owner's page:

| `state` | Meaning | The owner's page |
| --- | --- | --- |
| `clear` | Nobody would have been written to twice | Always clear too |
| `possible` | The messages in `with` went out in that time | Says how many people got both, which can be none |
| `overlap` | Another of your own proposals in `own_plan` reaches the same people | Shows the same people |
| `unknown` | Something is missing, and `reasons` say what | Unknown, or clear if all that is missing is a load made before someone joined, and every address in the loads was already in Mango |

A saved customer flow keeps every proposal `unknown` at best until a day after
the flow was turned on, because Mango does not hold what it would have sent
before that. `customer_flows_not_compared` counts these flows, and the owner's
page says the same. A retired flow, or a draft replaced through `previous_id`,
no longer counts. A proposal beside one of yours without counted people is
`unknown` too.

The page alone counts who got both your message and one that went out. You
choose the addresses you load, so that count, even rounded or over a minimum
size, would tell you whether a known address is subscribed. `possible` depends
only on what went out and when. `people_at_most` is the most people it could
be, from the copies sent and the people Mango counted. It is null when Mango
could not count your people. `own_plan` is exact, because Mango chose the
people in both proposals. A run of welcome mail is compared over its whole
time, so record shorter runs for a closer answer. `near` still names only the
messages within a day of yours. When someone joined the segment after a load,
load that time again.

Copies of one message are one send per UTC day. A send that runs past midnight
UTC stays one, unless it paused for an hour there or lasted a day or more.

Recording 20,000 subscribers took about 2.5 seconds on a local build. Loaded
sends never enter Mango's own
sent counts, and its 24-hour frequency limit does not read them.

The owner can load a CSV on the page with `email` and `sent_at` columns, and
optional `subject`, `campaign`, `status` and `id`. Times need a zone.

## Compare competing newsletters

Request `reports:comparison` separately for the paired installation. Check
`tools/list` for `mango.issues.compare`. Existing reporting, eligibility and
sending scopes do not include this read. Use the exact IDs from the schedule
receipts or, with separate access, from `revision_history`. Call `tools/call`
during the subject wait and again after the cutoff or late provider events.

```json
{
  "name": "mango.issues.compare",
  "arguments": {
    "revisions": [
      {
        "campaign_id": "<market>",
        "revision_id": "<market-1>"
      },
      {
        "campaign_id": "<harvest>",
        "revision_id": "<harvest-1>"
      },
      {
        "campaign_id": "<weekly>",
        "revision_id": "<weekly-1>"
      }
    ]
  }
}
```

Supply **one to five distinct pairs** in the order you want to compare them.
Check `maxItems` for `revisions` in the installed tool’s input schema.
A duplicate or oversized list fails the whole call. Separate calls have
separate observation times.

Match each entry in `revisions` by position, then confirm its IDs, version
and active state. If only Harvest has no matching approved single-step
newsletter, the second entry is `null` and Weekly stays third. Drafts,
welcome flows and multi-step campaigns are outside this read. If the company
requires approval, follow [Collect an approved result](#collect-an-approved-result)
with the same arguments and requestState. A successful retry reads current
evidence. Stop on a pause or withdrawal. A comparison cannot release a hold.

Read `as_of` as the UTC completion time of this read. All revisions come
from one database batch. **At each decision**, capture the exact ordered pairs,
versions, UTC `as_of`, returned counts, gaps and decision time in the
company’s private review record. Keep each snapshot separately. If the
decision predates the first capture, mark what was visible then unknown. A later provider event can refer to an earlier
handoff. Its event time cannot tell you when Mango learned of it. The
acceptance and delivery evidence available at an earlier approval, eligibility
decision or attempt is unknown from this report.

- **Frozen target.** `approved_at` dates the revision approval. `at_approval` is the saved email count. `approval_frequency`
  counts frequency exclusions in that approval snapshot. They may overlap
  other reasons. Inspect `total`, then `subject_test.sample`, its zero-based
  `variants` and the `remainder`. These are the original assignments. Each
  group reports `retained` rows and a `frozen` count only if the saved target
  and retained population agree. `waiting_for_winner` counts queued remainder
  rows awaiting a decision. Check the schedule report for holds.
- **First check.** Compare `checked` with `frozen`. The observed checks are
  `passed`, `permission`, `membership` and `other`. Only complete checks give
  `eligible_at_first_check`. A skip can occur before a check. A retry can
  fail frequency protection after a pass. `frequency_exclusions` counts
  recorded frequency skips at dispatch and overlaps `skipped`. The exact
  check time is unknown. Local pacing can preserve a pass while deferring
  the request. A later frequency skip can leave one pass and zero attempts.
- **Attempts.** `attempted` counts recipients with a positive counter,
  `retried` those with more than one, and `attempts` includes every counted
  attempt. `refusals` counts explicit provider rejections, even on a later
  successful retry. `accepted_after_refusal` counts retried recipients with
  both rejection and acceptance evidence. `failed` is a current state and
  includes unconfirmed outcomes. Never subtract acceptance from attempts
  to calculate refusals. In each group, `first_attempt_window.earliest` and
  `.latest` bound the first counted starts in UTC. They exclude retry times.
  The window is null for zero attempts, incomplete coverage or a missing
  first start. These clocks do not date the decision or provider response.
- **Coverage.** `recorded_outcomes` counts retained provider attempt records
  with a result. `unknown_outcomes` counts explicit uncertain results among
  them. Later evidence can update a result. `outcome_gaps` counts rows where
  outcome records and attempts disagree. `outcomes_complete` requires an
  intact population and matching counts on every row. It can be false
  during settlement, after erasure or for older sends. Zero means none
  recorded. Leave missing evidence unknown.
- **Acceptance.** `accepted_recipients` counts unique frozen recipients with
  an acceptance timestamp within that revision. Check `accepted_after_pass`
  and `accepted_without_check` for direct evidence of a first pass or a
  missing check on those rows. An ID-less 202 counts in
  both acceptance and `handoff_unknown`. See `accepted_unknown` for that
  overlap and `unknown_without_acceptance` for uncertain rows without an
  acceptance timestamp. A lost reply leaves acceptance unresolved.
  `delivered` counts retained delivery events. `delivered_without_recorded_acceptance` counts deliveries
  that still lack acceptance evidence. Reconcile uncertainty with
  the owner and never treat a count as permission to retry.

For one frozen recipient a lost response can leave zero accepted, zero
delivered and one uncertain (`handoff_unknown`). The copy may have
arrived, so Mango counts it as received from its handoff. That reader is
held at review and dispatch for 24 hours, or for their own longer
interval, and can then get a later issue. The uncertain copy is never
sent again. If a second issue passed
its first check before the loss and waited for pacing, it can retain one
pass, record one frequency skip and make zero attempts. Late delivery
changes the first issue’s counts to 0/1/0. A later processed event changes
them to 1/1/0. Neither event reopens the skip. A 202 without a message ID
already counts as accepted for frequency protection while still uncertain.
The shared frequency rule also applies between newsletters and welcome
email in either order. Keep unresolved outcomes open for the owner. With
`campaign_id`, `mango.newsletter.report` gives `uncertain_readers_url`,
the page that names the affected readers to signed-in staff.

For example, Market can show two acceptances from two attempts while
Harvest has one acceptance in each of two sample variants and two readers
waiting for a winner. Weekly can show one refusal and zero acceptances.
Check each issue’s gaps before interpreting those numbers.

Keep each revision’s counts separate. A sample and its variants describe
the same assignments. Never add them to the total or assume different
issues reached different people. Counts cannot establish prior delivery
to a reader, clearance for another touch or permission to send.

Here is a worked comparison from two separately scheduled issues. The
sample has two assignments to variant 0 and one to variant 1. Read the
first two rows during the wait and the last two after the cutoff.

| Group at observation | Frozen | Eligible at first check | Attempts | Refusals | Accepted | Frequency skips |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First issue, sample | 3 | 3 | 3 | 0 | 3 | 0 |
| First issue, waiting remainder | 3 | unknown | 0 | 0 | 0 | 0 |
| Competing issue | 3 | 3 | 4 | 1 | 3 | 0 |
| First issue, settled remainder | 3 | 0 | 0 | 0 | 0 | 3 |

The competing issue also reports three frequency exclusions **at approval**.
One 429 followed by acceptance explains the fourth attempt there.
These counts explain seven attempts across the two issues.
They cannot establish which readers overlapped or which send caused a skip.
Never sum revision counts for unique reach or use this report as an audience.

### Private transport chronology

Keep a separate UTC timeline **for each installation** from independently
authorized transport evidence. Never transfer a script, observation or
decision to another copy. Record the source, observation time, request kind and count,
response or loss, and when each later signed fact became available. Include
sender checks and signup confirmation requests, which consume pacing slots
without counting as newsletter attempts. In a synthetic rehearsal record
the edge script before running it (for example, one 429 then success, a
dropped reply or a 202 without an ID). Record actual arrivals and responses
separately. A script alone cannot establish that a request arrived.

Five signup submissions can all return HTTP 202 with
`confirmation-required` and leave four pending captures. The edge can
accept the first confirmation, see no arrival for a paced signup or
duplicate, reject another with 400 and accept the last while losing its
reply. The public response cannot distinguish these cases. An edge’s
planned 202 does not prove Mango saw it. For one known request use only
the [separate confirmation handoff](#trace-one-signup-confirmation) with
`confirmations:read`. Comparison access cannot read that evidence.

Keep the timeline and snapshots private. Do not join counts to recipient
records or across issues. Never infer permission, delivery, recipient
identity or absence of contact. Leave discrepancies open for owner review.
Never resend or submit another signup to find out what happened.

## Stop or undo queued work

To stop your own ordinary or delegated schedule, call `mango.issues.cancel` with
`{"campaign_id":"<campaign ID>","revision_id":"<revision ID>","idempotency_key":"market-stop-1"}`
and separate `campaigns:cancel` access. If the reply is lost, check the exact
revision with the owner. A company approval request waits at `/agents`. Under autonomous or
review policy cancellation takes effect immediately when `cancelled` is
true. Review cannot restart it. A false result made no change. Check the
current report before acting. Only the scheduling agent in the same
Business with the same sponsor can use this tool.

A request in flight stays uncertain until its outcome is known. A definite
rate rejection that would otherwise retry becomes a cancellation skip
in either order. A refusal with no retry left before the sample cutoff
is a failure. After a Worker upgrade, allow a scheduled tick to settle
previously queued retries and read the report again. Keep the original
schedule and cancellation keys for reconciliation.

Correct a draft with `mango.issues.draft` and its campaign ID. For scheduled
work, confirm cancellation first. Aggregate counts cannot prove there
were no attempts or identify a safe audience for a resend. Reconcile
provider evidence with the owner before any correction. A new issue needs
its own key, audience, permission, review and scheduling checks.

The owner can pause, resume or cancel on the campaign, including while
agents are stopped. The native controls are `POST /api/campaigns/{id}/pause`,
`/resume` and `/cancel` on that campaign. Before any handoff, a reviewer
can use **Undo** at `/agents` for the exact scheduled revision. After a
handoff, cancel remaining work and reconcile uncertain provider outcomes.
Cancellation skips pending work. It cannot recall accepted mail.

Before a Worker return, stop new schedule requests. Reject pending
approvals, pause agents and cancel each remaining agent schedule, including
paused, review-held and partially sent issues. Reconcile every uncertain
handoff using the original provider evidence. Defer the return while any
remain unresolved. Keep the history and idempotency records intact. An
older Worker can mistake a missing agent decision for missing sender
evidence. Never reapprove, replay or recreate that send.

## The weekly issue

1. **Read how the newsletter stands.** `mango.newsletter.report` returns email
   contacts by status, the last 30 days' subscribers in and out by capture method (unrecognized methods grouped as `other`), and
   the newest issues with their state. Each sent issue includes its
   recipients, deliveries, clicks, unsubscribes and complaints. Open rates
   appear only as an estimate, and only when the owner turned open tracking
   on. Results are counts: this report holds no subscriber address or name.
   After an interruption, [check the scheduled issue](#check-a-scheduled-issue)
   before drawing conclusions from the list.
   - To report on one week, pass its `from` and `to`. `list.window` then gives
     the subscribers at each end, the net change and the joins and leaves in
     `[from,to)`. A company week can start mid-day in UTC: Monday in Brisbane
     starts at `14:00:00Z` on Sunday. `last_30_days` stays as it is, so an
     import earlier that month does not count as this week's growth. A `partial`
     window starts before `recorded_from` or ends later than now. Null counts
     were never recorded. They are not zero.
   - Read `signup_cohorts.rows` to compare confirmed readers by list and signup
     source. Pass `from` and `to` as UTC dates or instants ending in `Z` and
     optionally `list`, which limits only cohorts. The default window
     is the 30 days ending now. Each address counts once per list on its first
     required confirmation in `[from,to)`. A `partial` window extends beyond
     recorded coverage. An unrecorded list returns `no_source`.
   - Only a linked form capture supplies a source such as Social or Search.
     Missing or conflicting sources stay `unknown`. Check `confirmed_by` to
     distinguish CSV confirmation times from Mango confirmations. Categories
     outside letters, digits, underscores and hyphens are grouped under null.
   - `engaged` counts readers who later clicked a tracked email link for the
     same sender and list through `as_of`, including clicks after `to`.
     Repeated clicks count once. `automated_only` counts readers with scanner
     activity alone. Current email or topic opt-outs (`opted_out`) can overlap
     either count. Erasure removes the reader from these cohorts. The report
     covers all issues even when `campaign_id` selects one issue below.
   - Pass `campaign_id` for the active email revision's accepted, bounced,
     failed, skipped and unresolved counts. Unsubscribes can overlap delivery.
     After a bounce, `bounces_by_domain` gives recipients, delivered, bounced,
     `hard_bounces` and the reasons per mail domain, so a block at one mail
     service shows. A `null` domain sums domains with fewer than 10 recipients
     and erased readers.
     Do not resend. A soft bounce does not stop the next issue, but three in a
     row stop mail to that address, so settle a block before the third. You
     cannot choose readers by address. Ask the owner to edit the audience
     segment under **Audience** and exclude an email address that contains
     `@` and the domain. Review again, and remove it when the block is lifted.
     `unique_clickers` counts people across steps. `human_clicks` includes
     repeats and excludes automated requests.
   - Match `links[].positions` to the one-based order of links in the saved
     issue. Links sharing a destination share credit. The latest qualifying
     human click across campaigns and channels wins. Check the metric, windows,
     `attributed_goals` per link and `attributed_without_link`.
   - `attribution.observed` covers recorded goals for this issue's recipients
     since handoff. Credit can go to this issue, elsewhere, or remain unknown.
     `unattributed_fraction` uses observed goals as its denominator. An empty
     denominator returns null. Mango cannot count events it never received.
2. **Choose an audience.** Call `mango.audiences.list` to get the IDs and names
   of the newsletter list, staff selections and your own saved segments.
   Use `mango.segments.preview` for delegated segments. Always pass the
   inspected `segment_revision` when copying a managed segment into a draft.
   An audience can be empty.
   Its `confirmed_opt_ins` answers how many addresses each list gained:
   - It counts distinct email addresses per list (the consent category, such
     as `newsletter`), each on the UTC date it was first confirmed in the
     window. Confirmation means the recipient pressed Confirm, or an import
     carried the earlier platform's confirmation time. Company signup numbers
     count only completed Mango confirmations. Imported history is excluded.
   - Pass `from` and `to` (a UTC date or an ISO instant ending in `Z`) for a
     `[from,to)` window. The default is the 30 whole UTC days before today.
     Pass `list` to count one list.
   - Every answer has `as_of`, `source`, `definition` and `coverage`.
     `confirmation_rate` is a numerator and denominator over the window's
     confirmation-required submissions. `excluded` holds what was left out:
     pending, lapsed or never-sent confirmations, duplicate submissions,
     repeat confirmations and single opt-ins.
   - `status` tells the answers apart. `complete` means a zero is a real zero.
     `partial` means the window starts before Mango's coverage or is still
     open. `no_source` means Mango holds no records for that list and gives no
     count, and `needed` says what would make it countable. `read_failure`
     also gives no count.
   - A caller without `campaigns:read`, or without a policy, is refused before
     any count is read.
3. **Draft this week's issue.** Call `mango.issues.draft` with a `subject` and
   an HTML `body_html` written from what the company shipped. You can add a
   `preheader`. Mango adds the postal address and unsubscribe footer, and
   writes the plain-text part. When Run Edit Run sends the mail, it adds the
   footer to each reader's copy, and an owner's test can arrive without it.
   `{{displayName | fallback: there}}` greets a
   subscriber by the whole saved name. First names alone need a property the
   owner defines: see [Personalization](./first-newsletter.md#personalization).
   If the review’s `advisories` say no reader has a value for a token,
   everybody would read its fallback.
   - Include `tracking_enabled: true` with content to propose tracking link
     clicks. New issues default to off, and a sent issue cannot be counted
     later. Ask the owner before the first one. Omitting it preserves an edit's saved
     choice. Check the returned value in the draft and review.
   - Pass the chosen `audience_id`. For a segment you or another agent made,
     also pass the `segment_revision` you inspected with `mango.segments.preview`.
     Mango copies a saved segment's conditions into the draft. Changes to the saved segment do not change those conditions.
     Without an audience choice, an existing draft keeps its audience and a
     new one starts with newsletter subscribers.
   - To select an audience for an existing issue without changing its content
     or timing, pass just the `campaign_id` and `audience_id`, with
     `segment_revision` for an agent's segment.
   - To propose a send time, give `send_at` as `YYYY-MM-DDTHH:MM` in the
     newsletter's time zone and `why_this_time`. Saving a time leaves the
     issue in draft.
   - To change a draft that is still a draft, pass its `campaign_id`.
   - The draft waits on the owner's **Decision Desk** under **Waiting for
     approval**, marked "Drafted by" your agent. Its review page and Activity
     name your agent too.
4. **Read back the draft and its audience.** The draft's result, and
   `mango.issues.review` at any later time (its `campaign_id`, or the most
   recently changed draft when left out), run the
   review page's approval checks. They return:
   - the saved campaign and revision IDs, revision timestamp (`saved_at`), subject and draft state;
   - the selected audience ID and current name when available, plus counts of
     candidates, exclusions and eligible email contacts. Check
     `audience.selection_recorded` to see whether this revision has a saved
     audience ID. When false, Mango shows the newsletter list if its rules
     match, or a `custom` audience with no ID. Keep an existing choice.
     If missing, select the audience authorized by the company before scheduling. A recorded
     choice does not grant consent or approve a send. Counts work before
     a send time is proposed. Zero means the count was computed, while `null`
     means the audience could not be evaluated;
   - whether the draft has a postal address on file;
   - each blocker in plain words, with its next step;
   - `owner_request`, when the company's mail to customers and prospects is off.
     Ask the owner once, only when `ask_now` is true. No agent can turn it on.
     The draft stays a draft. Review it again after the owner has;
   - the advisories;
   - how many checks passed;
   - how many recipients its configured send steps would reach.

   Correct content, audience or timing within the brief and review again.
   Route sender settings and required human decisions to the owner.

   Keep the `receipt_id` returned by `mango.issues.draft`. Keep the original
   key and arguments. For a fresh comparison, call
   `mango.issues.review` with `campaign_id` and `campaigns:read` access.
   Match the ID in `draft_receipts`. Owners can open **Agent draft receipts**
   on the review page. Both show up to 50 recent saves, newest first.

   - `unchanged` means the saved proposal matches the current draft, including
     normalized content, subject test, tracking, sender, timing and audience conditions.
     Restoring identical values can produce a match again.
   - `superseded` means the proposal differs, even with the same subject.
   - `unknown` covers older saves without evidence, unreadable receipts and
     comparisons outside the same draft revision. A missing ID proves nothing.

   Activity keeps a versioned SHA-256 fingerprint alongside its existing
   attribution and subject. It cannot reconstruct earlier copy or establish
   approval, historical recipients or consent. Eligibility is always current.
   Keep Activity intact across upgrades. Older Workers ignore the fingerprint
   and saves made without one remain unknown.

5. **Commit a ready issue separately.** Follow [Schedule a ready issue](#schedule-a-ready-issue)
   with the indicated tool and scope, or leave it for native approval on the Decision Desk.
6. **Discard a draft if it should never go out.** Pass `campaign_id`,
   `revision_id` and `saved_at` from `mango.issues.review` to
   `mango.issues.discard`, with a new `idempotency_key`. The draft leaves
   **Waiting for approval** and appears as cancelled in campaign history.
   A draft with a booked sponsor or a campaign with an approved schedule
   is ineligible. If the draft changed since review, read it again first.

## What stays with the owner

The owner can still approve and control a campaign on the review page.
The owner also handles common first-send blockers.

- a mail provider (`mango.setup.status` says which request to make);
- the business postal address and sender identity in Settings;
- the sender inbox check;
- allowing a link host that is not on the allowed list. Read
  `newsletter_links` in `mango.setup.status` before you write. If
  `own_website_missing` names the company’s own site, ask for it early. It is
  empty as well while Mango knows no website; `next` then says so.

An argument refusal can name the field to fix, for example
`{"code":"invalid_arguments","field":"send_at","reason":"invalid"}`.
It lists up to six wrong fields at once in `problems`, each with what it
`expected`, so correct them together.

A new write with a field the tool does not have is refused with
`undeclared_arguments` before anything runs. `arguments` names the extra
fields and `accepts` lists the ones the tool takes. Send what you meant
under one of those names, or leave it out, and call again with the same
`idempotency_key`. Reads still answer, and so does repeating a write that
already ran. The extra field had no effect there, and `_notice` says so.
