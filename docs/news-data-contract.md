# Public News data contract

`v_public_newsletters` provides approved or sent issues that have been published to the web and are still visible.

| Field | How to use it |
| --- | --- |
| `newsletter_id` | Numeric issue ID. |
| `slug` | Stable path segment. Link to `/news/<slug>`. |
| `subject` | Plain-text issue title. |
| `summary` | Plain-text summary of up to 300 characters, displayed in the News list and at the top of the issue. Older issues may have a null summary. |
| `period_start`, `period_end` | Inclusive dates for the reporting period in Honiara. The newsletter readers also supply a formatted `periodLabel`. |
| `web_published_at` | Web publication timestamp. |
| `body_html` | Sanitised HTML with placeholders for figures, stories and photos. The server sanitises it again and fills placeholders on each request. Use the rendered `html` from `getPublished(slug)` or the first result of `listPublished()`, which `/news` displays in full. The rendered body excludes the cover, which is supplied separately. |
| `cover` | The result of `await getNewsletterCover(newsletter)`. `listPublished()` and `getPublished(slug)` already supply it. It is either `{ url, alt, width, height }` or `null`. |

Issues can be published without a photo. The cover is the first photo placeholder in the issue that still passes the newsletter consent check when the page loads. If the first photo is withdrawn, the next eligible photo becomes the cover. When `cover` is null, the issue can be displayed without an image.

Use `cover.url` for the image source, `cover.alt` for alternative text, and `cover.width` and `cover.height` for the web image dimensions. Published issue covers have a same-origin URL that works on the News list and issue pages. The image request checks that the issue is still public and its cover is still allowed.

On wide screens, place the cover on the left and let the story flow beside it and continue across the full width below it. Center the subscribe button in the available space immediately after the story. Stack the cover above the story on narrow screens and use a single text column when there is no approved cover.

```json
{
  "newsletter_id": 24,
  "slug": "2026-11-16-to-2026-11-29",
  "subject": "Clean water, closer to home",
  "summary": "An update on rainwater tanks and school support.",
  "period_start": "2026-11-16",
  "period_end": "2026-11-29",
  "web_published_at": "2026-12-01T03:00:00.000Z",
  "body_html": "<p>{photo:2c1e5a9b-7a11-4f09-bd27-802aa43ac152}</p><p>The field team finished work on the rainwater tank.</p>",
  "cover": {
    "url": "/admin/newsletters/public-cover/2026-11-16-to-2026-11-29/2c1e5a9b-7a11-4f09-bd27-802aa43ac152",
    "alt": "Rainwater tank beside a community building",
    "width": 1024,
    "height": 768
  }
}
```
