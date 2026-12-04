# Staff guide: site content

How to change what the public website says about each business, and short pieces of text on the public pages. Everything you change is a **draft** until you choose **Publish**, and every version that was ever live is kept, so you can always go back.

**Who can do what**
- **Field agents, Editors, and Admins** save drafts and restore older versions as drafts.
- **Editors and Admins** can publish drafts.
- **Viewers** can see the content and its history, but cannot change it.

## Edit and publish a business profile or page text

1. In the staff menu, open **Site content**. You'll see two lists:
   - **Business profiles:** the "what it does" line shown on each business's public profile (Job Creation page and Impact Map).
   - **Page text:** short pieces of text on the public pages, such as the mission line on the home page.

   Each row shows the live text, whether a draft is waiting (and who wrote it), and when it was last published.
2. **Open the business or the piece of text** you want to change.
3. **Change the text** in the box under **Draft**, then choose **Save draft**.
   - Use plain text. Leave a blank line between paragraphs.
   - The limit is shown above the box. If the text is too long or has `<` or `>` in it, you'll see why, and what you typed stays in the box so you can fix it.
   - Saving again replaces the same draft. There's only ever one draft for each item, shared by everyone, so if a colleague has a draft waiting, you're editing theirs.
4. **Read the preview.** It shows the draft in paragraphs, as the public site will. The public site still shows the text under **Live now**.
5. When it's right, choose **Publish draft**. The public site shows the new text straight away, and the old text moves to **History**.

## Go back to an older version

1. Open the item, and find the version you want under **History**.
2. Choose **Restore as draft**. That text becomes the draft. **Nothing changes on the public site yet.**
3. Read the preview, then choose **Publish draft** if it's right.

## Good to know
- **A business that isn't shown publicly** is marked "Not shown publicly" in the list. You can still prepare its text.
- **Page text with nothing published:** the public page shows its built-in wording until you publish.
- **Every save, publish and restore is in the Audit log**, with who did it and when (`draft_save`, `publish`, `version_restore`).
- **Nothing is ever deleted.** Older versions stay in History.

## Which page text you can edit

Under **Page text**: the Home heading and mission statement, About's history and "who we serve" (also shown on Home), the intro on each Our work pillar page, Accountability's "how funds are used", the two Get involved intros on Contact, the Contact intro and the Donate intro. Plain text only: line breaks become spaces on the page.

## Team, partners and documents

Open **Site content**, then **Team**, **Partners** or **Documents** (the links under the page heading). Viewers can look; editors and admins can change things.

- **New items start hidden.** Nothing shows on the public site until you tick **Show on the public site** (for partners: **Show as a partner on the About page**) and save. Untick it to take an item off the site straight away. Photos and PDFs stop being served at the same moment.
- **Team** shows on About under **Board** (tick "Board member") or **Leadership**. A **named contact** also shows on Contact, with what people contact them about and, if you add one, a public email. Photos are cropped to a square and shrunk to under 200 KB.
- **Partners** are organizations from the contact list. Add a website and a logo (it's fitted into a 320 by 160 box). Partners can be hidden but not deleted, because inquiries point at them.
- **Documents** are PDFs up to 10 MB, listed under "Reports and documents" on Accountability. Anything that isn't really a PDF is refused, and so is a PDF with scripts, attachments or actions. If that happens, print the document to a new PDF and upload that.
- **Delete** appears only for a hidden item nothing else uses (a document the funding chart cites can only be hidden). The Audit log keeps a copy of what was deleted.
- These changes go live when you save; they don't have drafts. Every add, change, show, hide and delete is in the Audit log (`team_create`, `team_edit`, `team_delete`, `partner_create`, `partner_edit`, `document_create`, `document_edit`, `document_delete`).
