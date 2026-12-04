# Staff guide: field entries and contact inquiries

For SRCA staff who check what field agents send in from their phones. **Editors** and **Admins** can make changes. **Viewers** can open records to read them.

Sign in at `/admin` with your email, password and the code from your authenticator app. Your email and role show at the top right of every page, with a **Log out** button. Log out when you finish, especially on a shared computer.

Times on these pages are Solomon Islands (Honiara) time, because that's when the agent did the work.

---

## Finding your way around

The staff menu at the top of every page has seven items. Three of them are small menus: click one (or press Enter on it) to see its pages, and press Escape to close it. Opening one closes the other. On a phone they're all under **Menu**.

- **Overview**: the first page after you sign in. See below.
- **Goals**: how the field team is doing against its targets. See "Goals page" below.
- **Field work**: Field review, Sync conflicts, Projects & businesses, Field phones and Playbook.
- **Communications**: Contact inquiries, Newsletter (drafts and published updates) and Newsletter subscribers (who gets them by email).
- **Open projects**: active work, university applications and business inquiries.
- **Site content**: business profiles and page text.
- **Administration**: Staff and Audit log. Only admins see this.

You only see the pages your role can use. A **Viewer** sees the read-only pages; Field phones, Playbook and Administration don't appear. The page you are on, and the name of the menu it's in, are underlined in green.

The **Overview** starts with **Needs action today**, followed by **Admin tools**, **Field activity** and **Goals** when available. Each action row shows how many items are waiting and links to that queue. When everything is done, the callout says **Nothing needs action right now.**

## Goals page

Open **Goals** in the menu (`/admin/okrs`). The Key results charts show the current percentages and targets. Open **How we measure this** for the counts and definitions behind the numbers.

- **Activation (target 80%)**: of field staff who joined at least a week ago, how many had their first entry approved within their first 7 days. Low activation means new agents are getting stuck at the start: check their training and their phone.
- **Retention (target 75%)**: of field staff who started reporting at least 30 days ago, how many had an entry approved in the last 30 days. Low retention means agents who used to report have gone quiet.
- **Recent field reports** shows how many active projects and operating businesses are missing an approved field report recorded in the last 30 days. Open **How we measure this** to see the coverage count.
- **Supporter pipeline**: how many contacts are at each stage (New, Contacted, In conversation, Partner/Donor, Closed), and what share of inquiries have waited more than 5 business days for a reply.

Only **approved** entries count, so approving the review queue promptly moves these numbers. When there isn't enough to measure yet (for example, no field staff joined more than a week ago), a card says **Not enough data yet** instead of 0%. The targets and the 30-day window are set by the product owner; SRCA may change the window to 45 days if sites end up being visited monthly.

## 1. Reviewing entries

Open **Field work → Field review** in the menu (`/admin/review`).

- The tabs across the top are **Pending**, **Approved** and **Rejected**. New entries arrive in Pending.
- Each row shows the place, the agent, the kind of entry, when it was recorded and synced, how many photos it has, and how far the phone's location was from the place. A long distance is worth a second look: it can mean the agent picked the wrong place.
- "still uploading" next to the photos means the phone hasn't sent them all yet. Photos wait for Wi-Fi if the agent chose that, so this can take a day or two.
- Choose **Review entry** on a pending row. **View entry** opens a completed review or a read-only entry.

On the entry page you'll see everything the agent recorded: the date, the place, people served, business numbers, the story, the photos, and who gave consent.

## 2. Approve, send back, or correct

On a pending entry, choose **Go to decision** to jump to the approval and rejection buttons. The correction form is below them.

**Approve.** The entry is right. Tick **Feature in newsletter** if it's a good one for supporters, then press **Approve**. Approved entries count in the totals on the public website. If the button is greyed out, the entry has an open conflict: resolve that first (section 3).

**Send back (Reject).** Something needs fixing by the agent. Write what to fix in **Note to the field agent** (up to 300 characters, for example "Please add how many children came."), then press **Reject**. The agent sees your note on their phone the next time it syncs, and can fix and resend the entry.

**Correct this entry.** If you can fix it yourself (a typing mistake in a number or the note), change the values under **Correct this entry** and press **Save changes**. The entry stays in Pending so it can still be approved. If the agent changes the old copy on their phone at the same time, their change doesn't overwrite yours: it appears in Conflicts for you to choose.

You can only change entries that are still Pending.

## 3. Resolving conflicts

Open **Field work → Sync conflicts** in the menu (`/admin/conflicts`). A conflict means two copies of the same information disagree, and a person needs to choose. There are two kinds:

- **Same entry, two versions.** The entry was changed in two places (for example, you corrected it here while the agent edited it on a phone with no signal). The left copy is the one already on the server; the right copy arrived later.
- **Same business and month.** Two different entries both report one business's numbers for the same month. You choose which numbers are right, and which entry stays.

Choose **Review conflict** from the open list. The comparison calls the two copies **A** (already on the server) and **B** (arrived later).

- **The line at the top** says what differs, for example "2 fields differ: People served (175 vs 180) and Note."
- **The two cards** say who sent each copy, when it was recorded and synced, and which one is already on the server. **Open in the review queue** opens each entry.
- **The table** shows only the fields that differ, with each differing value highlighted. Long notes are cut short; press **Show full text** to read them. A location shows how far apart the two readings are, not coordinates. Fields that match are under **Show N matching fields**.
- **What the app noticed** lists plain facts the app works out itself: which copy is newer, whether a reviewer edited the server copy, how far apart the locations are, and which fields are empty in one copy.
- If a copy is missing a field (some old conflicts), it says **Not recorded in this copy**. Those fields can't be compared or chosen.

**Same entry:** for each field, choose **Keep A** or **Keep B**, then press **Resolve**. **Keep all of A** and **Keep all of B** do every field at once.
**Same business and month:** choose **Keep this report** under A or B, then press **Resolve**. The numbers that differ are listed underneath.

**Suggest a merge (optional).** Admins and editors can press **Suggest a merge**. The app asks Anthropic's Claude (up to 10 seconds) and shows two or three sentences and a suggested choice for each field. **Suggestion only. You decide.** **Use suggestion** fills in the choices for you; nothing is saved until you press **Resolve**, so check each one first. The AI gets only the differing values, the facts listed above, and when each copy was recorded. It never gets anyone's name, a location, a photo, consent details or story text (only how many words each version has). Notes have names and phone numbers removed first. The suggestion isn't saved. If the AI is down or slow, the page says **No suggestion available. Choose manually.** and everything else works as usual. Viewers don't see the button.

Resolving makes a new version and puts the entry back in Pending. It doesn't approve anything: review it as usual afterwards. For a "same business and month" conflict, the report you don't keep is sent back to its agent with a note saying why.

The history list shows a green pill for a kept copy or report and a blue pill when staff combined information. **Phone copy kept** means staff used the version the phone sent later. **Saved copy kept** means staff used the version already on the server. Choose **View conflict** to see the original reports and the resolution.

## 4. Checking consent, withdrawing consent, removing a photo

On an entry page, each photo shows whether there are people in it and, for each person, their name, whether they agreed to the **Website** and the **Newsletter**, and the guardian's name for a child. Below the photos, **People and consent** lists everyone named in the entry's photos or story.

- A photo with people but no consent is marked "No consent: will stay hidden from the public site". It never appears publicly.
- A photo marked **(removed)** or a person marked **Consent withdrawn** has been taken back. It no longer appears anywhere public.

**If someone no longer agrees to appear** (act the same day):

1. Open the entry and find the person under **People and consent**.
2. Choose **Withdraw consent**. The next page says exactly what will happen: how many photos of them will be removed, and which stories will be withdrawn.
3. Optionally write a short reason (for example, "asked by phone on 2 December"). Only staff see it.
4. Choose **Withdraw consent** again to confirm, or **Cancel**.

Every photo showing that person disappears from the public site at once and its files are deleted; stories naming them are withdrawn. This can't be undone. Your name and the time are recorded.

**To take down just one photo** (for example, it's blurry or shows something it shouldn't): choose **Remove photo** under it, check the photo on the next page, and choose **Remove photo** to confirm. It disappears from the public site at once and its files are deleted.

Only Admins and Editors see these buttons. If the page says the files "couldn't be deleted from storage yet", the photo is already hidden from the public; tell the technical contact so they can finish the clean-up.

## 5. Approving a Pijin playbook card

The Coach on the agents' phones shows short business tips, called cards. There are 30: the original 24, plus four for running a visit (`PB-VIS-01` to `04`) and two for group sessions (`PB-GRP-01` and `02`). On the phone each card is four numbered steps: **Look, then ask**, **Say it simply**, **Do it together now** and **Close with one step**. The agent ends with **Record the commitment**, which starts a visit entry with a note like "Card PB-REC-01. Commitment: … Next visit check: …". You'll see those notes in the review queue.

Every Pijin card starts as a draft. Agents see a "DRAFT, needs SRCA review." label on it. The Pijin texts were rewritten for the new layout, so every Pijin card is a draft again unless someone had already approved it (approved cards weren't changed).

To approve one, a staff member who reads Pijin well, as before:

1. Opens **Playbook Pijin text** (the link under the top bar, or `/admin/playbook`). Cards still waiting are listed first, each with its Pijin text and the English title beside it.
2. Reads the card. If it's right, chooses **Approve Pijin text**.

That removes the DRAFT label. Phones show the card without it after their next sync. Your name and the time are recorded.

**Reading a card's text.** Each line starts with a short English label, such as `You'll see:`, `Ask first:`, `Say:`, `Check:`, `Needs:` or `Next card:`. The labels stay in English on Pijin cards too: the phone uses them to build the numbered steps and shows its own headings, so they aren't part of what you're checking. Check the words after each label.

**Local examples.** Every card has a "Local example" line waiting for a real story from an SRCA visit. Until someone adds one, it says `[add one from a real SRCA visit]` and the phone hides it. Send good examples to the technical contact with the card's code.

**Find the right card.** The Coach's five yes/no questions also have Pijin drafts. Corrections to them go to the technical contact, like card corrections.

If the text needs changing, there's no card editor yet: send the card's code (for example `PB-PRC-01`) and the corrections to the technical contact, then approve it once it's fixed.

Staff can't yet see the questions agents ask the Coach, or how agents rated the answers.

## 6. When an agent loses a phone

Act the same day.

1. Ask the agent which phone it was, and whether it might have entries that hadn't synced yet. Those entries are lost with the phone.
2. Open **Field phones** (the link under the top bar, or `/admin/field-devices`). It lists every phone that's signed in: the agent, the phone's name, when it signed in, and when it was last seen.
3. Find the lost phone and choose **Sign out this phone**. Its next attempt to sync is sent to the sign-in screen, and anyone who picks it up can't send or download anything with it. The agent's other phones keep working. (The phone also asks for a 4-number PIN after 15 minutes without use. After 5 wrong PINs it signs the agent out.)
4. If you can't tell which phone it is, sign out all of that agent's phones; they sign in again on the one they still have.
5. If the agent had an authenticator app on the lost phone, an Admin chooses **Reset MFA** next to the agent on **Staff and roles** (`/admin/staff`). Their old codes stop working. (Reset MFA doesn't sign out a phone by itself, so always do step 3 too.)
6. If the phone might be in the wrong hands for good, an Admin can also choose **Disable** next to the agent on **Staff and roles**. That signs out every phone they use; **Reactivate** undoes it.
7. When the agent has a new phone: if you reset their MFA, they can sign in with their password alone and should set up the authenticator again (steps 3 to 5 of section 7 below). Otherwise they just sign in again with signal. Their entries already sent are safe on the server.

The same goes for a phone that's simply **replaced** (broken, upgraded): sign out the old phone, and if the authenticator app moves to the new phone, use **Reset MFA** so the agent can set it up again.

## 7. Adding a new field agent

Only an **Admin** can do this. Each agent gets their own account; never share one.

1. Open **Staff and roles** (`/admin/staff`) and fill in **Create staff account**: the agent's full name, their email (in **Staff email**), **Role: Field agent**, and a temporary password of at least 12 characters (typed twice). Choose **Create account**. The agent appears in the list as **Field agent**.
2. Give the agent their email and temporary password privately (in person or by phone, not in a group chat). An authenticator app on their phone (Google Authenticator, Microsoft Authenticator) is **recommended, not required**, for field agents. Admins, editors and viewers must always have one.
3. **The agent signs in once at `/admin/login`, with signal.** They enter their email and temporary password and choose **Continue**. On **Set up an authenticator (recommended)**, they can set up the app or skip for now.
   - **Set it up:** scan the QR code in their authenticator app. If they cannot scan it, choose **QR code not working?** and use the manual setup key. Enter the 6-digit code from the app and choose **Confirm and sign in**.
   - **Skip for now:** they go straight on. They can set one up later by signing in at `/admin/login` again; the same page comes back each time until they do.
4. They see **"You’re set up."** with a button **Open the field app**. That's all the staff site does for them: field agents can't open any admin page (trying sends them back to the sign-in page).
5. **They sign in to the field app** (`/field`, or the button) with the **same email and password**.
   - With an authenticator: the app asks for the **next** code after it verifies their password. They wait for a new code if they just used one for setup. Codes change every 30 seconds. Once set up, the code is **always** needed unless an admin resets MFA.
   - Without one: the app proceeds directly to PIN setup.
   Then they choose a 4-number PIN for everyday use. Agents without an authenticator see a short note on the **Me** tab recommending one, with how to set it up. They can dismiss it; it doesn't appear anywhere else.

**Who has an authenticator.** The **MFA** column on **Staff and roles** shows **On**, **Not set up**, or, for field agents, **Not set up (optional)**. Encourage agents who handle many entries to turn it on.

**Locked out after wrong passwords.** After **10 failed sign-ins in 15 minutes**, a field agent's account is locked for the rest of those 15 minutes, even with the right password; they see the usual "not right" message. It unlocks by itself, and a successful sign-in starts the count again. Every attempt is in the audit log (`field_login_try`), with each failure (`field_login_fail`), the lockout (`field_lockout`) and each successful sign-in (`field_login`). If it happens and the agent didn't do it, someone may be guessing their password: sign out their phones, and choose **Disable** until they have a new password.

If the agent gets stuck (for example, they deleted the authenticator entry), an Admin chooses **Reset MFA** next to them on **Staff and roles**. They can then sign in to the field app with their password alone and set up an authenticator again from step 3.

**When someone leaves:** choose **Disable** next to them on **Staff and roles**. All their phones are signed out at once.

**The old workaround.** Before field agent accounts existed, Editors sometimes signed in to the field app with their own staff account, and that still works. It isn't recommended: an Editor can also approve entries, so the same person could record an entry and approve it, and their Coach questions and entries mix with their review work. Give everyone who collects data in the field a Field agent account.

## 7a. Adding or changing a project or business

Open **Field work → Projects & businesses** (`/admin/places`). Everyone can look; Editors and Admins can change things.

- **Add a project** or **Add a business** opens a short form. The location is optional, but if you give one it has to be inside Solomon Islands; field phones use it for entries saved without GPS. A business also needs the project that started it, and can have a monthly target (the revenue that covers all its costs, in SBD, 0 or more).
- Phones get a new place, or any change, the next time they sync.
- **Archive** sets the status to Closed. Field staff can't pick it for new entries after their next sync, but it stays on old entries and in reports. Nothing is deleted, and you can change the status back on the same page.
- **Show on the public site** decides whether it appears on the map and public pages.
- A business's "What it does" line is typed once when you add it. After that, change it in **Site content**, so its drafts and history stay in one place; the business page links there.

## 8. Making, checking and publishing a newsletter

A newsletter issue is a short update for supporters, built from approved field entries. It goes on the public **News** page (`/news`) once an Admin or Editor approves it, and at the same moment it's emailed to everyone on the subscriber list.

**Viewers** can read every issue and its figures but see no buttons.

**Making a draft**

1. Open **Newsletter** in the menu (`/admin/newsletters`).
2. Under **New draft**, choose the period (the last 14 days are filled in) and choose **New draft**. It can take up to 15 seconds.
3. The draft uses only **approved** entries dated in that period, their **published** stories, and photos where everyone in them agreed to the **Newsletter** as well as the website. Pending and rejected entries are never counted. Entries you ticked **Feature in newsletter** are mentioned first.

Every issue has the same layout, built by the website: an intro, Highlights, a section per pillar, Small businesses (each with what it does, when it started, people employed, monthly revenue, its monthly target and how close it is), Stories from the field, photos, and a closing "Why this matters". The AI only writes a few sentences in that layout, never the numbers: every number comes straight from the entries. If the AI is down or slow, or a sentence it wrote breaks the rules (for example it uses a number it wasn't given), the template sentence is used instead. Under **Status**, **Drafted** tells you which, and why. On a draft, **Redraft** builds the text again for the same period and asks the AI once more. It replaces the subject, summary and text, including your edits.

**Checking it**

- **Figures and their source entries** lists every number with the entries it came from. Open an entry to check a number. A number that looks wrong usually means an entry needs correcting, not the newsletter.
- **Sources** lists the linked field entries. Open one to review it. In a draft, use **Add a source** to link another approved entry from a public project or business in the issue’s period, or **Remove** to unlink one. Both actions are recorded. Check the preview after changing sources because the figures can change.
- **Preview, as /news shows it** is exactly what the public will see.
- Read every sentence. The AI is told to use only the facts given, but you're the check.
- Stories and photos appear only while consent allows them. If someone later withdraws consent, their story or photo disappears from every issue, past ones included, by itself.

**Editing**

Change the **Subject**, **Summary**, and **Text**, then choose **Save draft**. The summary appears in the News list and at the top of the issue. The text is simple HTML: `<p>` paragraphs, `<h2>`/`<h3>` headings, `<ul>`/`<ol>` lists with `<li>`, `<strong>`, `<em>`, and links starting `https://` or `/`. Anything else is removed when you save. Placeholders:
- `{fig:3}` shows figure 3 from the table. Don't type numbers yourself if a figure exists for it.
- A paragraph holding only `<p>{story:…}</p>` or `<p>{photo:…}</p>` shows that story or photo. Delete the paragraph to leave it out; move it to move it.

A cover photo is optional. Save any text edits before setting the cover or changing sources. Under **Cover photo**, pick a photo and choose **Set cover photo**. The picker only shows eligible photos from the linked sources. Setting the cover moves its photo placeholder to the top of the saved text. If its consent is withdrawn, News uses the next eligible photo in the issue. With no eligible photos left, News displays the site's decorative cover.

**Publishing**

Save the subject and complete the publishing checklist. A draft needs a summary of 1–300 characters, some text after formatting is cleaned up, and at least one linked source. The publish button is available when the saved draft meets these requirements. The server checks them again when you publish.

Choose **Approve and publish to /news**. The issue appears on the News page at once, at `/news/<start date>-to-<end date>`, with your name and the time recorded. After that it can't be edited (so what supporters read is what was approved).

Publishing also emails the issue to every subscriber. The confirmation says how many. Emails go out about one a second, so 200 subscribers take about 3 minutes. You can leave the page. The email has the same text and figures as the News page, without photos, plus a **Read it on our website** button and an **Unsubscribe** link.

If the issue page says **Email sending is switched off on this server**, the emails are queued but nobody gets them until the technical contact switches sending on. Then choose **Resume sending**.

**Check before you publish: a sent email can't be taken back.** Hiding the issue later stops emails that haven't gone out yet, but not ones already sent.

**Email to subscribers** on a published issue shows how many were sent, are still waiting, failed, or were skipped (the person unsubscribed before their turn). If any failed, choose **Retry failed**. If emails are stuck at "waiting" (for example, the site restarted while sending), the same button says **Resume sending**. Either way, nobody gets the issue twice. If emails keep failing, tell the technical contact.

**Taking it down**

On a published issue, write a short **Reason** (required, only staff see it) and choose **Hide from /news**. It leaves the News page at once and its link shows "page not found". It can't be shown again from this page; ask the technical contact if you need that.

**Subscribers**

**Communications → Newsletter subscribers** (`/admin/newsletters/subscribers`) lists everyone on the list, how they joined, and who has unsubscribed. Visitors can use **Subscribe to Newsletter** on News or follow the footer link to the same form.

- **Add subscriber** (Admins and Editors): only add a person who asked you for the newsletter, and tick the box saying they asked. The addition is recorded with your name.
- **Unsubscribe** records a request and removes the person from future sends. Staff additions respect existing opt-outs.
- **Export subscribers (CSV)** (Admins only) exports the list. The download is recorded. Keep the file private and delete it when you're done.
- Viewers can see the list but not change it.

**Deleting a draft**

**Delete draft** (drafts only) asks you to confirm on the next page. The entries it used aren't touched, and you can make a new draft for the same period afterwards. One period can have only one issue.

## 9. Contact inquiries (the supporter CRM)

Everyone who writes to SRCA through the website's contact form lands on **Communications → Contact inquiries** in the menu (`/admin/inquiries`). One person is one contact, matched by email address: if they write again, the new message is added to the same contact, and their page shows both.

**Who can do what**

- **Viewers** can read the list and every record, but see no buttons.
- **Editors** and **Admins** can change status and owner, mark an inquiry responded, add notes and contacts, run AI triage and accept or change its suggestions, and draft and send replies.
- Only **Admins** can export a CSV and set each person's pillar focus for the AI.

**The list**

Newest first, 50 to a page. Each row shows the name, organization, type, pillars, status, owner, when it arrived, and how long it has been waiting.

- **Needs a reply** (red badge): no one has marked it responded and it has waited **more than 5 business days** (Monday to Friday, Honiara dates; public holidays aren't skipped). When any are overdue, **View overdue inquiries** filters the list to those inquiries.
- **Filters:** search by name or email, then Type, Status, Pillar, Owner (or **No owner**), and **Needs a reply**. Choose **Apply filters**. **Clear filters** goes back to everything.
- **Spam** is hidden. Tick **Show spam** to see it; spam rows have a yellow **Spam** badge.

**An inquiry's page**

On a computer it has two columns; on a phone they stack.

- **Left:** the message, the inquiry details (type, giving range, university and program, pillars, kinds of support, region, the page they wrote from, newsletter opt-in, and their consent to be contacted), and the **Timeline**: everything for that email address, newest first. That's every inquiry they sent, each status change and who made it, notes, and emails the system sent them (such as the receipt email).
- **Right:**
  - **Status and owner.** Status is one of New, Contacted, In conversation, Partner/Donor or Closed; Owner is the staff member looking after them. Change either or both, then choose **Save** once. Status and owner belong to the person, so they're the same on all their inquiries.
  - **Response.** After you've replied to them (by email or phone), choose **Mark responded**. That clears the Needs a reply badge for this inquiry.
  - **Notes.** Write a note and choose **Add note**. Notes show newest first with who wrote them and when. They're for staff only and can't be edited or deleted, so keep them factual.
  - **Organization.** If they wrote on behalf of an organization, you see the other contacts there. **Add a contact at this organization** (name, email, optional role) adds someone you've met. People added this way haven't given consent to be emailed, so don't add them to mailings.

**When you're made the owner**

If someone else sets you as an inquiry's owner (with **Save**, or by accepting the AI's suggested owner), you get an email from SRCA's address: "You've been assigned: <name> (<type>)", with a short summary and a link to the inquiry. It never includes their message, email address or phone number; sign in to see those. Choosing yourself sends no email. If the email can't be sent, the save still works and the page says **Couldn't email the owner**: tell them yourself.

**Create a project or business from an inquiry**

An editor or admin opens the inquiry and chooses **Approve for a project or business**, then **Create project** or **Create business**. Select a pillar for a project. For a business, select the active project it belongs to. The new record appears in **Open projects** as internal and links back to the inquiry. Each inquiry can create one record. A university application already linked to a project stays in the university application workflow.

**AI triage**

Every new inquiry is checked by the AI a moment after it arrives. The **AI triage** box on its page shows what the AI suggests for:

- **Type** (it may differ from what the person chose on the form),
- **Pillars**,
- **Likely value** (Low, Medium or High: how much it could mean for SRCA),
- **Spam**,
- **Owner** (someone whose pillar focus matches).

Nothing changes until you decide, field by field:

- **Accept** uses the AI's suggestion. Accepting the owner is the same as choosing them under Status and owner, so they get the owner email.
- **Change** opens a list: pick the right value and choose **Save change**. Your choice is used and recorded alongside the original suggestion. Once staff review suggestions, the list page's **AI suggestions summary** shows how many they changed in the last 90 days.

The AI only sees the message (with the person's name, email addresses and phone numbers taken out), the type they chose, their organization, role and region, and each staff member's role and pillar focus, never staff names. If the AI is down when an inquiry arrives, the box says **Untriaged**; choose **Run triage** to try again. **Run triage again** replaces the suggestions and clears the decisions (past changes stay recorded).

Admins: set who looks after which pillars under **Pillar focus for AI triage** at the bottom of the list page. The AI uses it from the next triage.

**Drafting and sending a reply**

The **Reply** box on an inquiry's page is for your first answer to them.

1. Choose **Draft a reply** for an AI first draft, or just type your own. The AI may only use what's in their message and a short description of SRCA from our website. It's told not to invent facts, numbers, dates or promises. If the draft has numbers that aren't in their message, the page lists them: check those first.
2. Read and edit every sentence. **Save draft** keeps it without sending.
3. Choose **Send** to email it from SRCA's address. Replies come back to the office inbox. Sending marks the inquiry as responded. Or choose **Copy**, paste it into your own email, and then choose **Mark responded**.

Nothing is ever sent unless you choose **Send**. If sending fails, your text is kept and nothing reached them: try again or use **Copy**.

Every status change, owner change, note, responded mark, added contact, AI accept or change, draft, sent reply and export is recorded in the **Audit log** with your name.

**Exporting (Admins)**

**Export CSV** downloads exactly the list you're looking at, with its filters (all pages, up to 5,000 rows). Spam is left out unless **Show spam** is ticked. The export is recorded in the audit log with the filters and the number of rows. Any cell that a spreadsheet could run as a formula (starting with `=`, `+`, `-` or `@`) is saved with a leading `'`, so it shows as plain text. The file holds personal details: keep it on SRCA's drive only, and delete it when you're done.

---

**Something not working?** The technical contact has a runbook (`docs/runbook.md`) for sync problems, photo uploads, the Coach and lost phones.
