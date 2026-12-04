# SR&C website design guidance

Use the shared tokens in `public/css/tokens.css` and components in `public/css/components.css` with the public-site layouts in `public/styles.css`. Match the existing Nunito Sans type scale, colors, weights, and spacing; consult the brand master for the visual reference. Check contrast when choosing text and background colors.

## Layout and spacing

- Align page content and navigation to the shared site width and side gutters. Leave comfortable padding at screen edges; use the same alignment throughout the site.
- Place photos to the left of related text on desktop and above it on narrow screens. Use `.founders-layout` for this pattern. Balance the photo and text without forcing either to an awkward height.
- Group related content closely, separate distinct sections consistently, and size sections to their content. Avoid giant banners, excessive empty space, and repetitive sections.
- Put the information or action people came for where they can find it easily; avoid burying forms beneath unrelated sections.

## Type and content

- Follow the brand heading and body tokens for size, weight, and line height. Use the established heading colors with sufficient contrast, and use semantic heading levels.
- Use sentence case for headings and labels, except proper names. Keep copy clear, concise, and specific.
- Make supporting information such as an as-of date smaller and quieter than the information it describes, while keeping it legible.

## Cards and photographs

- Align card text to the left. Cards in the same row should have equal heights, consistent padding, and matching image ratios; let content determine their height instead of forcing empty space.
- Use relevant, respectful photographs. Preserve the image's proportions, review each crop for faces and important details, and avoid repeating the same photo in prominent sections when another suitable image is available. Do not stretch photos.
- The current pillar cards use the shared `--card-image-ratio`; use `object-fit: cover` and adjust `object-position` for each photo as needed.

## Motion and controls

- Use the shared inset navy underline for focused text fields, text areas, and dropdowns. Keep the resting background on click, tap, and keyboard focus. Omit the outer ring.
- Use brand navy (`#102A43`) for date and time field text, including the browser's placeholder in an empty field. Use the shared form styles so the donor site, admin site, and field app follow the same rule.
- Keep automatic homepage photo transitions slow and subtle. Respect reduced-motion preferences.
- Provide visible, accessible arrows for carousels visitors are expected to browse. Use clear labels and keyboard access. Do not add visible slideshow controls to a section unless that interaction is wanted.

## Review before finishing

Check desktop and phone layouts, actual photo crops, wrapping, alignment, spacing, contrast, keyboard access, and the real destination of links and forms. Keep existing page-specific treatments when they serve the content, but do not introduce new inconsistent styles without a reason.
