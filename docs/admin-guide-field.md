# Staff guide: field entries

For SRCA staff who check what field agents send in from their phones. You need a staff account with the **Editor** or **Admin** role to make changes. **Viewers** can read everything here but see no buttons.

Sign in at `/admin` with your email, password and the code from your authenticator app. Your email and role show at the top right of every page, with a **Log out** button. Log out when you finish, especially on a shared computer.

Times on these pages are Solomon Islands (Honiara) time, because that's when the agent did the work.

---

## 1. Reviewing entries

Open **Field review** in the menu (`/admin/review`).

- The tabs across the top are **Pending**, **Approved** and **Rejected**. New entries arrive in Pending.
- Each row shows the place, the agent, the kind of entry, when it was recorded and synced, how many photos it has, and how far the phone's location was from the place. A long distance is worth a second look: it can mean the agent picked the wrong place.
- "still uploading" next to the photos means the phone hasn't sent them all yet. Photos wait for Wi-Fi if the agent chose that, so this can take a day or two.
- Click the place name to open the entry.

On the entry page you'll see everything the agent recorded: the date, the place, people served, business numbers, the story, the photos, and who gave consent.

## 2. Approve, send back, or correct

At the bottom of an entry there are three choices.

**Approve.** The entry is right. Tick **Feature in newsletter** if it's a good one for supporters, then press **Approve**. Approved entries count in the totals on the public website. If the button is greyed out, the entry has an open conflict: resolve that first (section 3).

**Send back (Reject).** Something needs fixing by the agent. Write what to fix in **Note to the field agent** (up to 300 characters, for example "Please add how many children came."), then press **Reject**. The agent sees your note on their phone the next time it syncs, and can fix and resend the entry.

**Correct this entry.** If you can fix it yourself (a typing mistake in a number or the note), change the values under **Correct this entry** and press **Save changes**. The entry stays in Pending so it can still be approved. If the agent changes the old copy on their phone at the same time, their change doesn't overwrite yours: it appears in Conflicts for you to choose.

You can only change entries that are still Pending.

## 3. Resolving conflicts

Open **Sync conflicts** in the menu (`/admin/conflicts`). A conflict means two copies of the same information disagree, and a person needs to choose. There are two kinds:

- **Same entry, two versions.** The entry was changed in two places (for example, you corrected it here while the agent edited it on a phone with no signal). The left copy is the one already on the server; the right copy arrived later.
- **Same business and month.** Two different entries both report one business's numbers for the same month. You choose which numbers are right, and which entry stays.

Open a conflict from the list. The page calls the two copies **A** (already on the server) and **B** (arrived later).

- **The line at the top** says what differs, for example "2 fields differ: People served (175 vs 180) and Note."
- **The two cards** say who sent each copy, when it was recorded and synced, and which one is already on the server. **Open in the review queue** opens each entry.
- **The table** shows only the fields that differ, with each differing value highlighted. Long notes are cut short; press **Show full text** to read them. A location shows how far apart the two readings are, not coordinates. Fields that match are under **Show N matching fields**.
- **What the app noticed** lists plain facts the app works out itself: which copy is newer, whether a reviewer edited the server copy, how far apart the locations are, and which fields are empty in one copy.
- If a copy is missing a field (some old conflicts), it says **Not recorded in this copy**. Those fields can't be compared or chosen.

**Same entry:** for each field, choose **Keep A** or **Keep B**, then press **Resolve**. **Keep all of A** and **Keep all of B** do every field at once.
**Same business and month:** choose **Keep this report** under A or B, then press **Resolve**. The numbers that differ are listed underneath.

**Suggest a merge (optional).** Admins and editors can press **Suggest a merge**. The app asks Anthropic's Claude (up to 10 seconds) and shows two or three sentences and a suggested choice for each field. **Suggestion only. You decide.** **Use suggestion** fills in the choices for you; nothing is saved until you press **Resolve**, so check each one first. The AI gets only the differing values, the facts listed above, and when each copy was recorded. It never gets anyone's name, a location, a photo, consent details or story text (only how many words each version has). Notes have names and phone numbers removed first. The suggestion isn't saved. If the AI is down or slow, the page says **No suggestion available. Choose manually.** and everything else works as usual. Viewers don't see the button.

Resolving makes a new version and puts the entry back in Pending. It doesn't approve anything: review it as usual afterwards. For a "same business and month" conflict, the report you don't keep is sent back to its agent with a note saying why.

A resolved conflict shows the same page, read only, with the copy you kept marked **Kept**.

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

The Coach on the agents' phones shows short business tips, called cards. Every Pijin card starts as a draft. Agents see a "DRAFT, needs SRCA review." label on it.

To approve one, a staff member who reads Pijin well:

1. Opens **Playbook Pijin text** (the link under the top bar, or `/admin/playbook`). Cards still waiting are listed first, each with its Pijin text and the English title beside it.
2. Reads the card. If it's right, chooses **Approve Pijin text**.

That removes the DRAFT label. Phones show the card without it after their next sync. Your name and the time are recorded.

If the text needs changing, there's no card editor yet: send the card's code (for example `PB-PRC-01`) and the corrections to the technical contact, then approve it once it's fixed.

Staff can't yet see the questions agents ask the Coach, or how agents rated the answers.

## 6. When an agent loses a phone

Act the same day.

1. Ask the agent which phone it was, and whether it might have entries that hadn't synced yet. Those entries are lost with the phone.
2. Open **Field phones** (the link under the top bar, or `/admin/field-devices`). It lists every phone that's signed in: the agent, the phone's name, when it signed in, and when it was last seen.
3. Find the lost phone and choose **Sign out this phone**. Its next attempt to sync is sent to the sign-in screen, and anyone who picks it up can't send or download anything with it. The agent's other phones keep working. (The phone also asks for a 4-number PIN after 15 minutes without use. After 5 wrong PINs it signs the agent out.)
4. If you can't tell which phone it is, sign out all of that agent's phones; they sign in again on the one they still have.
5. If the agent's authenticator app was on the lost phone, an Admin chooses **Reset MFA** next to the agent on **Staff and roles** (`/admin/staff`). Their old codes stop working. (Reset MFA doesn't sign out a phone by itself, so always do step 3 too.)
6. If the phone might be in the wrong hands for good, an Admin can also choose **Disable** next to the agent on **Staff and roles**. That signs out every phone they use; **Reactivate** undoes it.
7. When the agent has a new phone: if you reset their MFA, they first set up the authenticator again (steps 3 to 5 of section 7 below), then sign in to the field app. Otherwise they just sign in again with signal. Their entries already sent are safe on the server.

The same goes for a phone that's simply **replaced** (broken, upgraded): sign out the old phone, and if the authenticator app moves to the new phone, use **Reset MFA** so the agent can set it up again.

## 7. Adding a new field agent

Only an **Admin** can do this. Each agent gets their own account; never share one.

1. Open **Staff and roles** (`/admin/staff`) and fill in **Create staff account**: the agent's full name, their email (in **Staff email**), **Role: Field agent**, and a temporary password of at least 12 characters (typed twice). Choose **Create account**. The agent appears in the list as **Field agent**.
2. Give the agent their email and temporary password privately (in person or by phone, not in a group chat). They need an authenticator app on their phone, such as Google Authenticator or Microsoft Authenticator.
3. **The agent sets up their authenticator once, with signal.** On their phone's browser they open `/admin/login`, enter their email and the temporary password, and choose **Continue**. The page **Set up your authenticator** shows a setup key (there's no QR code): in their authenticator app they add an account named *Solomon Rise & Care* and type the key in by hand. Then they type the 6-digit code the app shows and choose **Confirm setup and sign in**. Help them with this the first time; typing a long key on a phone is fiddly.
4. They see **"You’re set up."** with a button **Open the field app**. That's all the staff site does for them: field agents can't open any admin page (trying sends them back to the sign-in page).
5. **They sign in to the field app** (`/field`, or the button) with the **same email and password** and the **next** code from their authenticator. The code they just used for setup can't be used again, so they wait until the app shows a new one (codes change every 30 seconds). Then they choose a 4-number PIN for everyday use.

If the agent gets stuck at step 3 or 5 (for example, they deleted the authenticator entry), an Admin chooses **Reset MFA** next to them on **Staff and roles**, and they start again from step 3.

**When someone leaves:** choose **Disable** next to them on **Staff and roles**. All their phones are signed out at once.

**The old workaround.** Before field agent accounts existed, Editors sometimes signed in to the field app with their own staff account, and that still works. It isn't recommended: an Editor can also approve entries, so the same person could record an entry and approve it, and their Coach questions and entries mix with their review work. Give everyone who collects data in the field a Field agent account.

## 8. Making, checking and publishing a newsletter

A newsletter issue is a short update for supporters, built from approved field entries. It goes on the public **News** page (`/news`) once an Admin or Editor approves it. Email sending isn't switched on yet: it turns on after SRCA's email service (Amazon SES) gets production access.

**Viewers** can read every issue and its figures but see no buttons.

**Making a draft**

1. Open **Newsletter** in the menu (`/admin/newsletters`).
2. Under **New draft**, choose the period (the last 14 days are filled in) and choose **New draft**. It can take up to 15 seconds.
3. The draft uses only **approved** entries dated in that period, their **published** stories, and photos where everyone in them agreed to the **Newsletter** as well as the website. Pending and rejected entries are never counted. Entries you ticked **Feature in newsletter** are mentioned first.

The AI writes the first version of the text, but never the numbers: every number comes straight from the entries. If the AI is down or slow, the draft comes from a plain built-in template with the same numbers; the page tells you which.

**Checking it**

- **Figures and their source entries** lists every number with the entries it came from. Open an entry to check a number. A number that looks wrong usually means an entry needs correcting, not the newsletter.
- **Preview, as /news shows it** is exactly what the public will see.
- Read every sentence. The AI is told to use only the facts given, but you're the check.
- Stories and photos appear only while consent allows them. If someone later withdraws consent, their story or photo disappears from every issue, past ones included, by itself.

**Editing**

Change the **Subject**, **Summary** (shown in the list on /news) and **Text**, then choose **Save draft**. The text is simple HTML: `<p>` paragraphs, `<h2>`/`<h3>` headings, `<ul>`/`<ol>` lists with `<li>`, `<strong>`, `<em>`, and links starting `https://` or `/`. Anything else is removed when you save. Placeholders:
- `{fig:3}` shows figure 3 from the table. Don't type numbers yourself if a figure exists for it.
- A paragraph holding only `<p>{story:…}</p>` or `<p>{photo:…}</p>` shows that story or photo. Delete the paragraph to leave it out; move it to move it.

**Publishing**

Choose **Approve and publish to /news**. The issue appears on the News page at once, at `/news/<start date>-to-<end date>`, with your name and the time recorded. After that it can't be edited (so what supporters read is what was approved).

**Taking it down**

On a published issue, write a short **Reason** (required, only staff see it) and choose **Hide from /news**. It leaves the News page at once and its link shows "page not found". It can't be shown again from this page; ask the technical contact if you need that.

**Deleting a draft**

**Delete draft** (drafts only) asks you to confirm on the next page. The entries it used aren't touched, and you can make a new draft for the same period afterwards. One period can have only one issue.

---

**Something not working?** The technical contact has a runbook (`docs/runbook.md`) for sync problems, photo uploads, the Coach and lost phones.
