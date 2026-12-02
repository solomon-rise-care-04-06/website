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

Open a conflict from the list. For each line that differs, choose **keep the left value** or **keep the right value**. Lines that match are kept as they are. **Keep all left** and **Keep all right** set every line at once. Then press **Save my choices**.

Saving makes a new version and puts the entry back in Pending. It doesn't approve anything: review it as usual afterwards. For a "same business and month" conflict, the entry you don't keep is sent back to its agent with a note saying why.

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
5. If the phone might be in the wrong hands for good, also pause the agent's account on the staff page. That signs out every phone they use.
6. When the agent has a new phone, they sign in again with signal. Their entries already sent are safe on the server.

## 7. Adding a new field agent

Field agents need their own account. **The Staff and access page (`/admin/staff`) can't create field agent accounts yet.** It only offers the Admin, Editor and Viewer roles, and field agents can't set up their authenticator app there. Until that's added, ask the technical contact to create the agent's account. Give them:

- the agent's full name and work email
- which projects and businesses they'll visit

The agent then signs in on their phone the first time with signal, using their email, password and authenticator code, and chooses a 4-number PIN for everyday use.

---

**Something not working?** The technical contact has a runbook (`docs/runbook.md`) for sync problems, photo uploads, the Coach and lost phones.
