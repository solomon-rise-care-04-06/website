# Staff sign-off checklist

Before SRCA signs off on the handoff, a member of SRCA staff does three everyday tasks **with no developer help**: publish an update, approve a field entry, and export the CRM. This page is the script for that check and the place to record that it passed.

The step-by-step help for each task is in the staff guides:
[site content](admin-guide-content.md) · [field entries and the CRM](admin-guide-field.md). The technical side is in the [README](../README.md) and the [runbook](runbook.md).

## Before you start

A developer may set things up, then must stay hands-off while the staff member works.

- [ ] The staff member has an **Admin** account at https://www.solomonrisecare.com/admin and their authenticator app is set up. (Exporting the CRM needs Admin; publishing and approving also work for Editors.)
- [ ] **Field work → Field review → Pending** has at least one entry. If it's empty, submit a test entry from the field app first.
- [ ] **Communications → Contact inquiries** has at least one inquiry.
- [ ] Agree which text will be published. A small, harmless change is best, such as one business's "what it does" line. Every version is kept, so it can be put back afterwards.

## 1. Publish an update

1. Sign in with your password and authenticator code.
2. In the staff menu, open **Site content**.
3. Open the business profile or page text you agreed on.
4. Change the text in the box under **Draft**, then choose **Save draft**.
5. Read the preview. The public site still shows the text under **Live now**.
6. Choose **Publish draft**.
7. Open the public page in another tab and check that the new text is there.

**Passes if** the new text shows on the public site.

To put the old text back: open the item, find it under **History**, choose **Restore as draft**, then **Publish draft**.

## 2. Approve a field entry

1. Open **Field work → Field review**. New entries are on the **Pending** tab.
2. Choose **Review entry** on a pending row and read it: place, people served, business numbers, story, photos and consent.
3. Choose **Go to decision**, then **Approve**. (If **Approve** is greyed out, the entry has an open conflict: resolve it under **Field work → Sync conflicts** first.)
4. Check that the entry moved to the **Approved** tab.

**Passes if** the entry is on the Approved tab. Approved entries count in the totals on the public website.

## 3. Export the CRM

1. Open **Communications → Contact inquiries**.
2. Leave the filters as they are (or set them to what you want in the file).
3. Choose **Export CSV**. The file downloads with every inquiry the list shows, across all pages.
4. Open the file in Excel or Google Sheets and check that the rows match the list.
5. The file holds personal details: keep it on SRCA's drive only, and delete it when you're done.

**Passes if** the CSV opens and matches the list on screen.

## Check the record

Open **Administration → Audit log**. All three tasks should be there under the staff member's name: `publish` (site content), `approve` (field entry) and `crm_export` (CRM export, with the filters and number of rows).

## Sign-off record

| Task | Date | Staff member | Passed with no developer help? | Notes |
|---|---|---|---|---|
| Publish an update | | | | |
| Approve a field entry | | | | |
| Export the CRM | | | | |

Witnessed by (team member): ____________________

If any step needed help, write down where the person got stuck. That's a gap in the staff guide, and it should be fixed before sign-off.
