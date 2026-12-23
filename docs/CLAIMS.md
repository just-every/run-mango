<!-- Generated from CONTRACT.md by contract-docs. Edit CONTRACT.md, then regenerate. -->

# Mango homepage claims

A claim is done when every clause behind it is done, missing when every one is missing, and partial otherwise.

| # | Claim | Clauses | Status |
| --- | --- | --- | --- |
| 1 | Newsletters people are glad to get. | `HOME-002` partial | partial |
| 2 | Write it, approve the exact version that goes out, and send it only to people whose yes is on record. | `CAMP-002` partial; `AUD-010` done; `CAMP-020` partial; `CAMP-021` partial; `CAMP-004` partial; `CAMP-007` done; `AUD-002` done; `CONT-003` partial | partial |
| 3 | 100% free, open source alternative to Mailchimp and Klaviyo | `HOME-002` partial; `DATA-001` partial; `DATA-002` partial | partial |
| 4 | Five calm steps, from the first signup to the delivery report. | `FORM-001` partial; `CAMP-002` partial; `AUD-010` done; `CAMP-020` partial; `CAMP-021` partial; `CAMP-004` partial; `CAMP-006` partial; `SEND-001` partial; `SEND-006` partial | partial |
| 5 | Readers join on your own signup page and, by default, confirm by email first. | `FORM-001` partial; `CONT-009` partial; `CONT-028` partial | partial |
| 6 | Start from a template or a blank page, choose who receives it, and preview it at desktop and phone widths. | `CAMP-002` partial; `AUD-010` done; `CAMP-020` partial; `CAMP-021` partial; `BUILD-002` partial; `CAMP-003` partial; `CAMP-022` done | partial |
| 7 | Pick the date and time. The calendar shows what is planned for the week or the month. | `CAMP-006` partial; `CAMP-015` partial | partial |
| 8 | Someone on your team approves the saved version and its time together. That version is the one that goes. | `CAMP-004` partial; `CAMP-007` done | partial |
| 9 | Once Mango is online, it hands each letter to your mail provider and records what the provider reports. | `SEND-001` partial; `SEND-006` partial | partial |
| 10 | Every reader has a yes on record. Newsletters go only to people who signed up, or whose consent you vouch for when you add them. | `CONT-003` partial; `CONT-024` partial; `CONT-038` partial; `AUD-002` done | partial |
| 11 | Share the page or place the form on your own website. Insights counts views, signups and confirmations. | `FORM-001` partial; `FORM-005` partial | partial |
| 12 | For every signup, Mango keeps when and how the reader agreed, and the exact words they agreed to. | `CONT-003` partial | partial |
| 13 | Import a CSV file, or an export from Mailchimp or Klaviyo. You can undo an import, and people who opted out stay opted out. | `CONT-004` done; `CONT-006` partial; `CONT-010` partial; `MOVE-001` partial; `MOVE-002` partial | partial |
| 14 | Every newsletter carries an unsubscribe link. With SendGrid or Resend, a second link lets readers ask for fewer letters or pause for 30, 60 or 90 days. | `MSG-003` partial; `MSG-010` partial; `CONT-004` done; `CONT-016` done | partial |
| 15 | The version you approve is the version that goes out. | `CAMP-003` partial; `CAMP-022` done; `CAMP-004` partial; `CAMP-007` done | partial |
| 16 | Send a test to yourself and your team before anyone approves. | `CAMP-008` partial; `CAMP-019` partial | partial |
| 17 | Mango blocks approval until the sender, postal address, unsubscribe link, other links and audience are in order. | `CAMP-004` partial; `MSG-001` partial; `MSG-003` partial; `MSG-006` partial; `AUD-001` done; `AUD-010` done | partial |
| 18 | Mango records who approved which version, and when. The owner can require a second person, and decides whether a connected AI agent may approve or schedule at all. | `CAMP-004` partial; `CAMP-005` done; `OPER-004` partial; `OPER-005` partial | partial |
| 19 | An approved version and its list of readers can’t be changed; anyone who unsubscribes is still left out. Until sending starts, you can edit a copy to replace it and approve that. | `CAMP-004` partial; `CAMP-007` done; `CONT-004` done | partial |
| 20 | Choose the date and time; Mango starts sending then. | `CAMP-006` partial | partial |
| 21 | You pick the time in your newsletter’s time zone. Mango sends ten letters a minute unless whoever installs it raises the limit; letters still waiting at your deadline are skipped. | `CAMP-006` partial; `SEND-003` partial | partial |
| 22 | The calendar shows what is due. Each campaign’s schedule page shows the state of every step and what happened to its letters. | `CAMP-015` partial; `RESULT-001` partial | partial |
| 23 | Pause a campaign and resume it later, or cancel what is still waiting. Pausing doesn’t move the deadline, and a letter already sent can’t be recalled. | `CAMP-009` partial; `CAMP-014` partial | partial |
| 24 | Know what was delivered. Reports show what your mail provider confirmed. | `SEND-006` partial; `RESULT-006` partial | partial |
| 25 | A letter counts as delivered only when SendGrid or Resend reports it, once you connect that reporting. So far this is tested with replayed reports only, so compare your first send with your provider’s own count. | `SEND-006` partial; `DELIV-008` partial | partial |
| 26 | After a hard bounce or a spam complaint, Mango stops sending to that address. | `CONT-006` partial | partial |
| 27 | If Mango can’t tell whether a letter went out, it says so and never sends it twice. Open counts and forecasts are labelled as estimates. | `SEND-006` partial; `SEND-008` partial; `RESULT-009` partial; `PROP-008` partial | partial |
| 28 | With click tracking on, Mango counts clicks without the known automatic scanners, and can test two or more subject lines on part of your list. | `RESULT-005` partial; `EXP-001` partial | partial |
| 29 | Your list stays yours. Host Mango yourself and your list lives in your own Cloudflare account. | `DATA-001` partial; `DATA-002` partial; `MGMT-001` partial | partial |
| 30 | Your readers, letters and history stay in your own database. Your mail provider sees only the letters it delivers and who they go to. | `DATA-001` partial; `DATA-002` partial; `MGMT-001` partial; `SEND-001` partial | partial |
| 31 | Owners and admins can download the audience as a CSV file, with its consent history. | `DATA-001` partial; `OPER-004` partial | partial |
| 32 | The owner gives each person on the team one of six roles, and approvals and cancellations record who made them. | `OPER-004` partial; `CAMP-004` partial; `CAMP-009` partial | partial |
| 33 | The source is MIT licensed: you, your developer or your coding agent can change it. | `MGMT-002` partial | partial |
| 34 | Try it on your own computer first; nothing is sent from there. To send, put it online with a Cloudflare account, your own web domain and a SendGrid or Resend account. Those services may charge you. | `HOME-002` partial; `SEND-001` partial; `DELIV-001` partial; `DELIV-002` partial | partial |
| 35 | One line in a terminal starts Mango on your computer. Put it online when you are ready to send. | `HOME-002` partial; `OPER-001` partial | partial |
| 36 | Set up Mango and send a newsletter people are glad to get. | `OPER-001` partial; `CAMP-002` partial; `AUD-010` done; `CAMP-020` partial; `CAMP-021` partial; `CAMP-004` partial; `SEND-001` partial | partial |

Claims: 36; 0 done, 36 partial, 0 missing.
