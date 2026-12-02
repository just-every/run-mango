# Juniper Legal

Juniper Legal is an invented 25-lawyer employment law firm in Toronto. Its monthly newsletter helps Ontario employers and HR teams keep up with workplace law. Use synthetic subscriber records for this example. Newsletter interests describe requested reading topics and carry no case details or consent.

## Run the example

Start from a clean copy of Mango. The overlay replaces one configuration file, so save or merge any edits you have made to that file before copying.

```sh
cp examples/juniper-legal/config.ts src/ext/config.ts
rer install
rer setup --owner-email newsletters@juniperlegal.example
rer dev --detach
```

Use the [local setup and tool download recovery steps](../../README.md#run-it-on-your-computer) if needed. Open the private dev URL in the same environment. In **Set up your sender identity**, enter **Juniper Legal**, use `newsletters@juniperlegal.example` and `hello@juniperlegal.example` as From and Reply-to, and use the synthetic postal address `100 King Street West, Toronto, ON M5X 1A9, Canada`. In **Audience → Signup-form settings**, enter `One email newsletter per month` as the frequency disclosure. The sender and frequency are saved in this installation's data.

Open `/subscribe` to see the Juniper name, green primary action and Ontario employment law wording. The installed Lobby and app use the firm identity. The source marketing site's illustration assets and newsletter templates have their own source files.

## Register and use the newsletter interest field

In **Settings → Custom property definitions**, add the List property
**Newsletter interests** with key `newsletter_interests` and the options
**Workplace policies**, **Terminations** and **Accommodations**. Use the same
key in every Juniper installation that should import these values.

For scripted setup, the same definition can be registered through the
authenticated settings API. In the signed-in owner tab, run this in the browser
console. It uses the current session and can be rerun in the same installation.

```js
{
  const path = '/api/settings/properties';
  const definition = {
    key: 'newsletter_interests',
    label: 'Newsletter interests',
    type: 'list',
    options: ['Workplace policies', 'Terminations', 'Accommodations'],
  };
  const current = await fetch(path);
  if (!current.ok) throw new Error(`Property settings returned ${current.status}`);
  const { definitions } = await current.json();
  if (!definitions.some(property => property.key === definition.key)) {
    const saved = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(definition),
    });
    if (!saved.ok) throw new Error(`Property creation returned ${saved.status}`);
  }
}
```

Reload **Audience**, then use **Add a contact by hand**. As a sample, add Alex Morgan (`alex@example.test`) with **Workplace policies** selected. Enter `CA` and record synthetic permission given in writing at an earlier time, with the source and wording supplied by the sample scenario. Local double opt-in can leave the contact pending. The contact's interest is visible in the table regardless of its subscription state.

1. Under **Search contacts**, choose **Property value**, enter `newsletter_interests` as the key and `Workplace policies` as the value. The matching rows show their interests.
2. Select the matching rows. Choose **Export selected contacts** under **Bulk action** and click **Apply to selection**. When the job finishes, download the CSV. The `property:newsletter_interests` cell contains a JSON list, such as `["Workplace policies"]`. A contact with no saved value has an empty cell.
3. To import the selection into another Juniper installation, register the same definition there, upload the file in **Import contacts** and choose **CSV: non-subscribed**. Review shows the fields and subscription statuses it cannot restore. For example, a pending email has no confirmation evidence in this file. Use **Export audience** for the consent ledger and a complete local archive for backup.

## Check the campaign default

Start a **Blank newsletter**. Under **Selected channel steps**, choose **Add email step** and enter a local send time before 17:00. The step uses `America/Toronto` and proposes 17:00 on that day as its send-by deadline. For a later send, enter an explicit deadline after the send time. The API uses the same default when a step omits its deadline. Saving a draft still requires a later approval before delivery.

Juniper's three choices live in the example overlay and authenticated settings. Mango supplies the reusable branding, audience-column and schedule hooks. This local example uses no live sender or marketing provider.
