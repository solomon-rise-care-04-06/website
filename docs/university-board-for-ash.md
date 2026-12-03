# University project board: what to add to the public site (for Ash)

The staff side is done: projects, scoring, approval and milestone payments live at `/admin/projects` and on each inquiry's page (`/admin/inquiries/:id`). What's missing is the public half, which is yours: a page listing open projects, and two fields on the contact form so a university team can apply for one. Nothing in `donor-site/` was changed.

Everything you need is in `lib/university.js` (CommonJS, like `lib/newsletter.js`). Load it the way `donor-site/app.js` already loads the newsletter module:

```js
let universityModule;
const university = () => (universityModule ??= requireCjs('../lib/university.js'));
```

**Database access:** none to add. The donor site connects as `srca_app` (`RDS_USERNAME` from the `srca/db-app` secret), and migration 004 gives `srca_app` `SELECT, INSERT, UPDATE` on the university tables. `srca_inquiry_writer` exists but nothing uses it, so it needs nothing either.

## 1. The pages

**`/projects`**: the projects taking applications now.

```js
const projects = await university().listOpenProjects(pool); // pass your pool, or omit to use the main app's
```

Each row has `uproject_id`, `title`, `problem_statement`, `skills_needed`, `funding_usd`, `apply_by` (a date, or null for no deadline), `pillar_name`. Already sorted, soonest deadline first. Only projects that are open **and** not past their apply-by date (Honiara time) are returned, so you don't need to filter. Escape every field (`escapeHtml`), since staff type them.

Show for each: title, the problem, skills needed, funding (e.g. "$3,000"), "Apply by 31 Jan 2027" (or "No deadline"), and an **Apply** link. If the list is empty: "No projects are open right now. Check back soon, or ask us about a project idea" with a link to `/contact?type=university#inquiry`.

**`/projects/:id`** (optional): one project.

```js
const project = await university().getProject(request.params.id, pool); // null if no such project
```

It returns closed and past-deadline projects too, with `accepting: true | false`. For a missing id, use your 404. If `accepting` is false, show the project with "This project isn't taking applications any more" and no Apply link.

**Apply link:** `/contact?type=university&project=<uproject_id>#inquiry`.

**Nav:** add "Student projects" (or your wording) under Get involved, pointing to `/projects`.

## 2. Two fields on the contact form (university inquiries only)

In `donor-site/pages/contact-inquiry.html`, next to `university_program` (inside the `data-inquiry-university` block, so they only show for university inquiries):

| Field | `name` | Control | Rule (`validateInquiry` in `donor-site/inquiry-form.js`) |
|---|---|---|---|
| Project | `project` | `<select>`: "Not applying for a project" (value `""`) plus one option per `listOpenProjects()` row (value = `uproject_id`). Pre-select `?project=` from the URL. | Optional. If given, a whole number. |
| Team size | `team_size` | `<input type="number" min="1" max="20" inputmode="numeric">` | Required when a project is chosen; a whole number from 1 to 20. |

The message box is the team's proposal: when a project is chosen, label it "Your team's plan" and say "Tell us how your team would tackle this project". `createApplication` copies the message as the proposal (up to 4,000 characters, the same limit the form already has).

Since the dropdown is built from `listOpenProjects()`, `contactPage()` will need it for that render (only when `inquiryType === 'university'`).

## 3. Where to call `createApplication`

In `donor-site/db/inquiries.js`, `saveInquiry`, **after the `INSERT INTO public.inquiry ... RETURNING inquiry_id`** and **before `COMMIT`**, on the same `client`, so the inquiry and the application are saved together or not at all:

```js
if (values.inquiryType === 'university' && values.project) {
  const applied = await university().createApplication(client, {
    contactId: contact.contact_id,
    inquiryId,
    uprojectId: values.project,
    teamSize: values.team_size,
    proposal: values.message,
  });
  if (!applied.ok) {
    const refused = new Error(applied.error);
    refused.code = 'APPLICATION_REFUSED';
    refused.publicMessage = applied.error; // already written for the person filling in the form
    throw refused; // your catch block ROLLBACKs, so nothing is saved
  }
}
```

`createApplication` locks the project row, so if staff close the project at that same moment, one of the two waits for the other. It refuses (returns `{ ok: false, code, error }` and inserts nothing) when:

| `code` | When | `error` (safe to show) |
|---|---|---|
| `closed` | Staff closed the project, or it's funded | "That project is no longer taking applications." |
| `past_deadline` | Today in Honiara is after `apply_by` | "The deadline to apply for that project has passed." |
| `not_found` | No such project | "That project no longer exists." |
| `invalid` | Bad team size or empty proposal | e.g. "Team size must be a whole number from 1 to 20." |

**What the person sees when it's refused:** the form again (422), with what they typed, and that message at the top, plus "Choose another project, or leave Project empty to send this as a general university inquiry." In `POST /inquiries` in `donor-site/app.js`, the catch around `saveInquiry` currently turns every error into a 503 "Please try again". Add a branch first:

```js
if (error.code === 'APPLICATION_REFUSED') {
  errors.push(error.publicMessage, 'Choose another project, or leave Project empty to send this as a general university inquiry.');
  return contactPage(request, response.status(422));
}
```

Rolling back is the better choice here: the person is still on the page and can fix it. (If you'd rather keep the inquiry and drop only the application, skip the `throw`; the inquiry then arrives without a project and staff follow up.)

## 4. Tests to add on your side

These depend on your form, so they're yours to write (the staff side is covered by `test/university.test.js` and `test/e2e/projects.spec.js`):
- A university inquiry with no project chosen saves as before, with no `university_application` row.
- A university inquiry for an open project saves one inquiry and one application, linked by `inquiry_id`, with the team size and the message as the proposal.
- A closed or past-deadline project shows the message above with a 422, and saves **neither** the inquiry nor an application.
- A repeat submission from the same email reuses the contact (your existing `ON CONFLICT (email)`), and the second application links to the second inquiry.
- `/projects` doesn't list closed or past-deadline projects.

## 5. Page text blocks (staff-edited text on public pages)

Staff can now edit short pieces of page text at **Site content** (`/admin/content`). Each piece is a `content_block` row named by `page_key` and `block_key`. These exist in `seed.sql` today:

| page_key | block_key | What it is | Most characters |
|---|---|---|---|
| `home` | `hero_title` | Home: hero title | 80 |
| `home` | `mission` | Home: mission line | 200 |
| `about` | `history` | About: our history | 1200 |
| `contact` | `intro` | Contact: intro text | 300 |
| `give` | `intro` | Donate: intro text | 400 |

Nothing on the public site uses them yet; that part is yours, if and where you want it.

**Read the live text** with `getPublishedBlock(pageKey, blockKey, db)` from `lib/versions.js`. It returns the published text as a string, or `null` if nothing is published yet. It never returns a draft. Pass your own pool as `db`:

```js
const { getPublishedBlock } = requireCjs('../lib/versions.js');
const mission = await getPublishedBlock('home', 'mission', pool).catch(() => null);
```

**Show it safely.** The text is plain, with a blank line between paragraphs. The server refuses `<` and `>`, but escape it anyway, then split it into paragraphs:

```js
const paragraphs = (text) => text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
body = body.replace('{{homeMission}}', () => (mission ? paragraphs(mission) : '<p>Your built-in wording here.</p>'));
```

- **Keep your current wording as the fallback** for `null` or a database error, so the page never shows an empty gap.
- **Business profiles need nothing from you.** Publishing a business profile updates `business.what_it_does`, which your Job Creation page and the Impact Map already read. A draft never reaches that column.
- **A new block for a page:** add a `content_block` row (via a small migration), and it appears on **Site content** for staff.
- **Grants:** none extra. The donor site connects as `srca_app`, and migration 005 gives it `SELECT` on `content_block` and `content_version`.

**Tests you might add:** with a published row and a newer draft, your page shows the published text; with no published row, it shows your fallback.
