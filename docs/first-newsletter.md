# Write your first newsletter

Everything you write in Mango starts as a draft. Saving a draft does not approve it, schedule it or send it, and you can save incomplete work at any time. This page covers writing and previewing; [Approval and sending](./approval-and-sending.md) covers the rest.

## Start a draft

Open **Campaigns**, choose **New campaign**, then **Blank newsletter**. The panel says "Write your own email. No AI or store connection needed." Mango creates a draft called "Untitled campaign" and opens it for review and editing. The other entries in that panel, such as store signals and saved suggestions, belong to optional modules and can be ignored.

## Fill in the message

The draft editor ("Edit draft") has these fields. Those marked "(required for approval)" can stay empty while you work.

- **Campaign name**: for your own reference.
- **Consent message category**: starts as `newsletter`. It must match the category your subscribers agreed to. Signups from the hosted form use `newsletter`.
- **Email subject** and **Email preheader**: up to 250 characters each.
- **Email body**: the message itself, up to 100 KB (102,400 UTF-8 bytes) per sent HTML or plain-text part. The editor measures an upper bound including saved names, the postal footer, unsubscribe and tracked links, and room for an open-estimate pixel.
- **Sender name**, **From email**, **Reply-to email** and **Physical postal address**: copied from your saved sender identity (see [Team and settings](./team-and-settings.md)). Approval requires them to match Settings exactly.

You may also see fields for SMS. Ignore them; they only matter if a step uses the SMS channel.

## Rich text or HTML mode

The email body opens in **Rich text** mode, with **Bold**, **Italic** and **Bullet list** buttons. Choose **HTML mode** to edit the markup directly. Mango accepts a deliberately small set of HTML:

- paragraphs, `div`, `span`, line breaks, rules, headings, bold, italic, underline, lists, blockquotes, tables, links and images;
- attributes limited to `title`, link `href`, image `src`, `alt`, `width` and `height`, and table `colspan` and `rowspan`;
- quoted attributes only; web links and image sources must be HTTPS, while contact links may use `mailto:`, `tel:` or `sms:`;
- images need explicit `width` and `height` of at least 2 pixels;
- a `style` attribute with simple inline styles: hex colours, font stacks such as `Georgia, serif`, font sizes from 10 to 72 pixels, spacing, borders and rounded corners;
- on tables, `role="presentation"`, `width`, `cellpadding`, `cellspacing`, `border="0"` and `align` (`left` or `center`); on table cells, `width`, `align`, `valign`, `dir` and a hex `bgcolor`.

Backgrounds go on table cells: a coloured band or button is a table cell with `bgcolor` or `background-color`, and a coloured page around your email is the one cell of a full-width table. The one exception is a single `div` at the top of the email wrapping it, which may set `background-color`; text sitting directly on that wrapper must also read on white, because on a narrow screen a long line can run past its edge. Widths go on tables, cells and images, heights on tables, rows, cells, images and empty boxes (such as a thin rule), and right-to-left text (`dir="rtl"`) on a table cell or inside one. Layout comes from tables: `display` is not allowed, and a row of cells is how you set things side by side.

Scripts, forms, stylesheets, classes, event handlers and malformed markup are not allowed, and they block approval. So do styles that hide text (`display:none`, tiny fonts, clipping, transparency, positioning, reversed text) and text whose colour is too close to its background. CSS functions such as `url()`, comments and `!important` are refused, and so is markup that mail clients read differently from how it looks, such as a closing tag written `</ span>`. Saving stores your HTML the way mail clients read it: elements are closed where they end, attributes get double quotes and character references become the characters they stand for, so the editor can show small changes after you save, and every mail client then reads the same email. Saving never changes a style or an attribute value: if mail clients would drop something you wrote (the second copy of an attribute written twice, or a table cell outside a table), the saved copy leaves it out too, so the checks judge exactly what your readers see. Each piece of text must be readable on the background of the table cell it sits in, or on white outside any cell: light text needs a dark cell around it. Because a cell grows to hold whatever it contains, nothing can push text out of its cell, so that is the only colour it is checked against. A rounded cell with a background needs at least as much padding as its corner radius, so no words sit in a corner the rounding leaves unpainted. A long word or web address in plain text simply runs on across the page, as it always has. Approval names each problem; Mango never rewrites a style to make it pass. An email that contains images or styles stays in HTML mode, so editing never loads remote images or drops your styling.

## Links

Add a link with **Add a link to the message**: choose Web, Email, Phone or Text, enter its label and destination, and optionally add an email subject or an email/text message. You can also write an `<a>` tag in HTML mode. Email links admit one address, with only `subject` and `body` parameters; phone and text links admit one E.164 or 10-digit US number, with visual separators. Contact links need no allowed host, are listed decoded in review, and are never rewritten or counted as clicks. Every link appears under **Saved links** with a label and a destination, and you can add or remove destinations there. A web destination's host must be in **Settings → Allowed link hosts** or approval is blocked. This starts with your app’s own host; add your website or shop there when you need it.

## Images

Mango can host your email images, so you do not need another image host. In HTML mode, choose **Insert image**, pick a JPEG, PNG, GIF or WebP file of at most 10 MB and 4096 pixels on each side, describe it (the description is shown when images are off and read by screen readers) and choose **Upload and insert**. Mango gives the image a permanent public address on your own domain, `/media/` followed by a long code, and puts an `<img>` tag with that address, its description and its size at the cursor; an image wider than the 600px email is shown at 600px. Every reader receives the same address, and Mango records nothing about who loads an image, so images never count opens.

Treat an uploaded image as published: anyone holding its address can load it, and it cannot be changed or deleted (only erasing a contact removes an image whose file holds that contact's address or phone), which is what guarantees that an approved letter's pictures stay exactly as approved. Approval checks that each of your own images is stored. A design import uploads its own photos for you. Scripts can upload too: while signed in, send the file as the `file` field of a form upload (`multipart/form-data`) to `POST /api/campaign-assets`, and the answer holds the image's address.

On a copy running on your computer, image addresses start with `http://`. A letter with your own images saves there and previews with its styling, and loading remote images in the preview shows them; approval and test sends say the images need an HTTPS address, so approve the letter from your hosted Mango.

## Import a 12ui design

If you design with [12ui](https://12ui.com), you can turn a design into the email body. Importing makes no request to 12ui and needs no 12ui key in Mango: you run the `12ui` command line tool with your own account, then import its files.

1. Draft designs from a brief. Describe the email, including the words it must say:

   ```sh
   12ui draft --concept "A newsletter email for Hilltop Orchard: single column, 600px wide, a hero photo, two short stories, one button and a footer" --aspect portrait --candidates 2
   ```

   It prints a run folder; the candidate images are in its `candidates` folder, for example `candidates/B.png`. If that folder is still empty, `12ui next <run-folder> --wait` finishes the download.
2. Convert the candidate you like into a LayerDoc, the structured description of the design:

   ```sh
   12ui convert <run-folder>/candidates/B.png --engine api --output layerdoc --model fast --out-dir ./orchard
   ```

   This writes `B.layerdoc.json`. Both commands spend from your 12ui account.
3. In the draft's email editor, choose **Import 12ui design**. Pick the `.layerdoc.json` file and the same PNG, enter where the design's button should link (an HTTPS address on your allowed link hosts), and check the **Brief**: it starts as the draft's name, subject, preheader and sender name, and you can paste in your own copy. Choose **Import design**. If the body already has content, Mango asks before replacing it.

Your browser cuts the photos out of the PNG, uploads them as Mango-hosted images and builds a 600px email from the layout: the design's colours (made darker or lighter where text would be hard to read), safe fonts, side-by-side photo and text sections, the button with your link, and Mango's own unsubscribe link and postal address in place of the design's footer. The body switches to HTML mode as an unsaved edit, and a summary lists:

- **Not in your brief**: every line the design wrote that does not appear word for word in your brief, highlighted. The image model writes its own copy and can invent claims, so read each one.
- **Images added**, with their descriptions and sizes.
- **Button**: its label and your link.
- **Left out**: icons, ornaments, the design's own unsubscribe link and any address it invented.

Nothing is saved until you choose **Save full draft**, and the summary says when the import is saved; **Discard changes** restores the saved body and removes the summary. Then preview and approve as usual: every approval check applies to the imported email. Mango refuses a LayerDoc version other than 2, a PNG that does not match the LayerDoc, a button link that is not HTTPS and an email whose measured sent size exceeds the 100 KB per-part limit, and leaves the body unchanged. On a copy running on your computer the import, save and preview work the same, with `http://` image addresses; approve the email from your hosted Mango, where its images are HTTPS.

## Design with 12ui

If your Mango holds your own 12ui API key (see [Getting started](./getting-started.md#optional-email-design-with-12ui)), the email editor also shows **Design with 12ui**, so you can make a design without leaving Mango. Without that key the button does not appear and Mango never contacts 12ui.

1. Choose **Design with 12ui**. The **Brief** starts as the draft's name, subject, preheader, sender name and current text; add the words the email must say and a note on style. Personalisation such as `{{first_name}}` is removed before anything is sent: 12ui receives only Mango's description of an email layout and your brief, never your contacts. Pick 2 to 4 designs and read the estimate, then choose **Generate designs**.
2. The designs appear under the editor as 12ui draws them, usually within a minute. You can keep editing or leave the page; the run belongs to the draft and is there when you come back.
3. Choose **Use this design** under the design you like. Mango asks 12ui for that design's layout, which usually takes one to two minutes and costs a little more; the estimate is shown before you choose.
4. When the layout is ready, Mango goes on if you have been waiting for it; if you kept working, the run says the design is ready and waits until you choose **Use design … in the email**, so nothing interrupts your typing. Mango asks where the design's button should link (an HTTPS address) and, if the body already has content, whether to replace it. Your browser builds the email exactly as **Import 12ui design** does, and the same summary highlights every line that is not in your brief.

Nothing is saved until you choose **Save full draft**, and approval checks apply as usual. Each design run spends from your own 12ui account (about $0.03 per design and $0.05 per layout at 12ui's prices, or free within its daily allowance), and Mango records each paid request with the campaign's costs. The designs stay under the editor until you save the draft with one or choose **Discard designs**, so **Discard changes**, reloading the page or starting another run loses nothing you paid for: choose **Use this design** again to rebuild the email from the same layout, and find an earlier run's designs under **Earlier designs**. If 12ui asks Mango to wait, the run says when Mango asks again. If the layout step fails (for example your 12ui wallet is empty), the run says so and keeps the designs: **Try the layout again** buys a new layout, or **Choose a different design**. If 12ui refuses, your allowance or wallet is used up, it does not answer, or the run takes longer than 15 minutes, the run says so in plain words and your draft stays as it was; any designs already drawn stay on offer, a run with none is cleared with **Dismiss**, and **Design with 12ui** starts a new run. 12ui and the services it uses (OpenAI, fal.ai, Google and Cloudflare) may keep your brief and the chosen design to improve 12ui, until you ask 12ui to delete them.

## The unsubscribe and postal footer

You do not write the footer. When you save from **Edit draft**, Mango adds a rule, your postal address and an **Unsubscribe** link to the end of the message, once. If you already placed `{{unsubscribe_url}}` or `{{physical_address}}` in the body, Mango adds only what is missing. The plain-text version is generated from the HTML with the real link addresses, and it is shown read-only under **Plain-text email**.

## Personalization

Text may include a name token with a mandatory fallback, for example `{{displayName | fallback: "friend"}}`. A token without a fallback blocks approval. `displayName` is the whole saved name, such as "Alex Example". A contact with no saved name gets the fallback, never their email address. A contact property's key works the same way, for example `{{first_name | fallback: "friend"}}` once you have defined and filled a `first_name` property. An Owner or Admin defines it under **Settings → Custom properties** with the key `first_name` and the type text. If you imported a column with that name, such as First Name, the property already holds everybody's value. A contact without a value, such as someone who joined with an email address only, gets the fallback.

## Who receives it

Under **Saved audience**, choose **Current estimate** to see who qualifies under the conditions in the editor. A blank newsletter can have eligible email readers with **0 messages planned**. You can save it before choosing a send time. When the counts change, compare them with the last check. Choose **Last check and exclusions** when available for the saved counts, reasons and how many eligible readers would see fallback text.

If someone joined or unsubscribed since the last check, choose **Refresh audience and checks** on the saved draft. This updates the counts without saving new wording or scheduling anything. A missing source or a change to the source during a check can leave the count unknown. Resolve the source problem and choose **Recheck sources**.

Under **Who should receive this?** the default is "Email subscription status is subscribed". You can add inclusion conditions and exclusions, such as an email address that contains a domain. Options that mention products, carts or orders need the optional store module and block approval without it. Consent, suppression and frequency protections always apply. A live line shows candidates, eligible contacts and excluded contacts. Contacts with no consent change or other activity in the last 12 months are excluded as "dormant". A contact who received a marketing email in the last 24 hours is excluded as "frequency-window". Approval freezes the list, so an issue approved within a day of the previous one leaves those people out even when it is planned for next week. The checks say how many and when to approve instead.

To reuse conditions, select a **Saved segment** under **Start from a saved segment**, then choose **Copy segment into draft**. This replaces the draft's inclusion and exclusion conditions. Review the live counts and save the draft. Later edits or deletion of the segment cannot change that saved or approved revision. Create and manage segments in [Audience](./signup-and-consent.md#saved-segments).

## Preview and save

Use **Campaign name** to tell drafts apart in **Campaigns**. To correct the title readers see, edit **Email subject**. In **Edit draft**, the read-only **Plain-text email** follows the body as you type. This is your working copy. The previews keep showing the last save until the next save succeeds.

1. Under **Saved revision content**, check the campaign name, revision and save time. If Mango flags separate plain text above the body, choose **Compare the saved plain text** to jump there. When a name changes the text, compare **With a display name** and **Without a display name**. Two greetings that read “Welcome, Alex Example” can say “Welcome, guest” and “Welcome, reader” when the name is missing.
2. If the draft has separate wording, open **Saved plain-text source** and compare it with **Plain-text email** in the editor. Mango generates plain text from the body when saving. Even a subject correction or pressing Enter can bring up **Replace separate plain text?** Compare **Saved plain text** and **Plain text after saving**. If the saved greeting says “reader” but the body uses `{{displayName | fallback: "visitor"}}`, choose **Keep editing** and change “visitor” to “reader” in the body to keep “reader” in both versions. Choose **Replace plain text and save** only if you want the new wording. To keep two different greetings, choose **Keep editing** and leave the full draft unsaved. You can still [change campaign tagging](#change-campaign-tagging) in Settings.
3. Choose **Save full draft** or **Save changes** at the top. Wait for confirmation and check the refreshed previews. A correction can keep the same revision number. Read the saved subject, switch between **Desktop email** and **Mobile email**, and check **Plain text · saved revision** again. Both widths show the same save, even on a narrow screen. Loose text, paragraphs, lists and tables each start their own line. Lists can appear as separate lines without bullets.

Save before stepping away. Mango asks before you leave with unsaved changes. When you reopen a draft, you get the last save. In **Campaigns**, filter **State** to **Draft** and choose the saved campaign name. Check the subject and opening line before editing.

**Discard changes** restores the copy you opened. **Discard draft** removes the whole draft from the active list. To reverse a saved correction, reopen the latest draft, put the earlier wording back into the affected fields and save once. Changing a subject back won’t restore earlier plain text. Put any greeting you kept into the body.

If the connection drops, [check what Mango kept](#if-a-draft-reply-goes-missing) before starting another draft or saving again.

The preview uses example values. Links are inactive and remote images stay blocked until you choose **Load N remote images**.

> **Tip:** Under **Send a test** you can send the saved draft to your own sign-in address (or any operator's), or to an address on the optional `MANGO_TEST_EMAIL_ALLOWLIST`. The subject is marked "[MANGO TEST — NOT A CAMPAIGN SEND]". It needs a configured mail provider. When Run Edit Run sends your mail, it adds the postal address and the unsubscribe link to each reader's copy, and a test can arrive without them.

## If a draft reply goes missing

**Starting a newsletter.** If Mango confirmed the draft but the editor didn’t open, go Back if necessary and choose **Open saved draft**. If the answer never arrived, choose **Check saved drafts**. This reads the list again without starting anything. It shows additions since the list you saw, or all saved newsletter drafts if your filters could hide drafts. A request can still finish after a check. Choose **Check again** or **View all drafts** before you decide to start another.

**Saving corrections.** If a reply is lost or somebody else saved first, keep this tab open. Choose **Check saved draft** if the comparison isn’t already open. Compare **Saved in Mango** with **Your edits in this tab**, including the subject, preheader, body and plain text. Open the HTML for exact wording. The previews below still show the earlier copy. You can also **Open saved draft in a new tab**. If the check fails, copy out anything you need and **Check again** when connected. A delayed save can still arrive.

- If the starting copy is unchanged, **Continue with my edits** checks again and lets you finish the correction. It saves nothing. Read the words before saving once.
- To work from the saved copy, choose **Use saved draft**, then **Replace edits with saved draft**. Mango reads the draft again. If it changed, compare the new words and choose again. **Keep editing** cancels the choice. Checking, cancelling and loading add no saves.
- If another tab saved a new version, start with that saved copy. For example, keep the new east gate directions and copy just your subject from **Earlier edits from this tab** into **Edit draft**. Copy any other settings you need before replacing the edits. Save once and check both previews. If Mango already has the right wording, no further save is needed.

**Go to my edits** lets you read or change your working copy while comparing. Checking alone won’t let a click or Enter overwrite a newer draft.

If someone saves again while you’re copying back corrections, compare again. **Earlier edits from this tab** keeps the copies in order. For example, if you’ve put back the new tea time but haven’t yet copied the reminder to bring a scarf, you can still find both in the first copy. Keep the latest room number and copy only the words you need. Dismissing one copy leaves the others here.

These copies live only in this tab. Inserting a block keeps them available. A successful full save clears them all, even if you copied back only some words. Check every copy before saving. Copy out anything you need before leaving, reloading or restarting.

**Inserting a reusable block.** In **Block builder**, **Insert reusable block** saves the body and the links in it. If the draft has separate plain text, [compare both greetings](#preview-and-save) first. Keep the draft as it is if you need the two versions to stay different.

If someone saved first or the reply went missing, choose **Check saved draft**. Compare the paragraphs and the number of linked copies before and after the attempt. A matching paragraph alone might be an independent copy. Choose **Use saved draft** and confirm. Keep a colleague’s correction, such as Saturday in place of Friday, and copy just your own change from **Earlier edits from this tab**. If the new copy is already linked, leave it in place. If the answer is still unclear, check again before inserting.

Check both saved previews. Other edits, such as a new subject, can still be unsaved. Use **Save full draft** to keep them. If you reorder linked blocks, save the full draft and check the order in both previews. The links move with the blocks. An insert clears the previous audience check. With no edits waiting, choose **Refresh audience and checks** to see the new counts.

**Reopening or handing over.** In **Campaigns**, choose **List**, **Draft** and **All channels**. Check [planned dates in the newsletter time zone](./approval-and-sending.md#find-draft-dates-in-campaigns). Compare creation times and revision IDs, then open the draft and read its saved wording. A title or time alone can fit several drafts. The same revision ID can survive several saves. Pass on the review link and the specific correction to check. Only saved words return after closing the tab.

## Change campaign tagging

1. In **Campaigns**, open the saved draft and note its **Revision ID**. If you have unsaved edits, keep that tab open and use another tab for Settings.
2. In **Settings → Web analytics tagging**, find **Campaign tagging**. Choose the **Campaign draft**. Two drafts can have the same name and change places. The list shows the end of each ID. Match the full ID below the list before saving. Switching drafts clears an unsaved choice.
3. Change **Tag this campaign's links** and select **Save campaign tagging**. This keeps the saved wording, including a separate plain greeting. Reopen the draft in **Campaigns** and check **Plain text · saved revision**, including **Without a display name** when shown.

Tagging adds missing UTM parameters to ordinary web links. Values you put in the link stay there even when you turn tagging off. **Track link clicks** is a separate choice in the editor. **Save analytics defaults** changes the starting values for new drafts.

**If someone saved first**, Mango stops your change. Check the latest draft before choosing again. A tagging change also makes an open editor’s copy older. [Compare and load the saved draft](#if-a-draft-reply-goes-missing) before reapplying just your correction. A full save still asks before replacing separate wording. If an old draft needs a link or footer repair that would replace that wording, tagging stops. Compare both versions before deciding whether to replace it.

**If the answer went missing**, reopen Settings and select the same revision to check. A late save can still arrive. The checkbox shows the last check. Someone else can save again while the page loads. If the choice is already right, leave it alone.

**To undo a change**, check the latest choice, switch it back and save once. This cannot bring back earlier words or earlier UTM values. If an older draft had no tagging settings, turning tagging on uses the defaults you loaded. Turning it off again keeps those values with tagging off.

**Other ways to edit.** Older tabs and tools can still overwrite fields they send, including tagging. An older tool repairing missing links or a footer can regenerate plain text. Booking a sponsor, changing a linked block or asking an agent to rewrite the draft can also change the wording without the editor’s prompt. Copy out special wording first and agree on one editor at a time.

## Publish a web version

After an email campaign completes, open **View schedule and results** and find **Public web version**. Choose **Publish web version**, then **Read public newsletter** to inspect the public copy. Only a saved approved email revision with a recorded hand-off can be published.

The reading copy replaces personalisation with neutral text and removes unsubscribe links, tracked redirects, tracking parameters and remote images. Your original sent revision stays unchanged. Review your wording: names or other information you typed directly become public. The archive at `/archive` includes an RSS feed and older-issue navigation. **Unpublish** removes the issue from the archive and feed, and its public page returns not found. Copies others have saved cannot be recalled.

In the saved email preview, open **Preview as a contact** to find a saved contact by email or phone. Mango uses that person's recorded display name and the same saved fallbacks as delivery; unavailable properties still use their fallbacks. Desktop, mobile, plain text and a labelled dark approximation all read the saved revision. The dark view approximates colour inversion; test your actual inboxes before sending. Remote images still require your permission and preview links stay inactive.

Review also lists missing image descriptions, skipped heading levels, vague link text, promotional wording and a sent-size upper bound near the limit. Findings name their locations; acknowledgement records the operator for that exact saved revision. Editing invalidates earlier acknowledgements, and acknowledging an advisory never bypasses contrast or other safety checks.

Use **Send a test** in campaign review to enter up to five email addresses separated by commas. Tests use the saved draft, carry a test marker, and grant no campaign approval. Unsubscribed and suppressed destinations are refused. The panel lists recent test destinations and the operator; attempts share the installation’s daily test allowance. Typed SMS tests remain unavailable.
