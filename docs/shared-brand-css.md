# Shared SR&C brand CSS

These files provide shared form focus styles and opt-in component classes. The local
website design supplied by the brand owner takes precedence over the earlier
standalone brand CSS: in particular, buttons use the site's small-radius corners,
hunter green at rest, and navy on hover. Page-specific layouts remain in their
own site styles.

Load `/css/tokens.css` before `/css/components.css`. The public site and admin
may also load `/css/fonts.css`; the field app should omit fonts.css and use its
system font stack. The font files are self-hosted in `public/fonts/`, with the
Nunito Sans license. Apply the component classes where needed. Text fields,
text areas, and dropdowns use a navy underline when focused. The underline
stays inside the control, and the field keeps its resting background.

Use brand navy (`--navy`, `#102A43`) for date and time fields, including the
placeholder Safari displays when a field is empty. The shared stylesheet
applies the rule to date, month, week, time, and local date-and-time fields.
In forced-colors mode, honor the user's system colors.

The requested names `--hunter`, `--navy`, `--cream`, `--white`, `--sage`,
`--jasmine`, `--blue`, `--space-1` through `--space-6`, `--radius`, and
`--focus-ring` are defined exactly. The earlier standalone stylesheet used
`--srca-*` names; new integrations should use the names in tokens.css rather
than maintain two competing token sets. The earlier `--srca-original-blue`
corresponds to `--blue`; `--pale-blue` remains a separate lighter accent.

Include real labels with controls, text labels for status badges, semantic table
headers and accessible names for icon buttons. The requested navy checked
checkbox relies on color alone visually; revisit its checked-state indicator for
accessibility with the brand owner. The chart colors and arch photo shape remain
available as design directions. These CSS files do not implement chart tooltips,
mobile navigation, form validation, or other JavaScript behavior. Check contrast
on the actual background, especially sage small text and pale-blue chart marks.

## Typography and shared components

Separate major page sections with a thin `--border-subtle` rule. Align the rule
with the content edges and keep related controls within the same group.

Use `srca-typography` on a section to apply the responsive type scale and
navy body text. Headings default to navy; add `srca-heading--hunter` or
`srca-heading--sage-large` where appropriate. Sage on cream or white is for
text at least 24 CSS pixels at the selected light weight; the H3 helper changes
to hunter at the mobile breakpoint. Avoid sage on smaller text or backgrounds
where its contrast is insufficient. A site's own CSS may affect precedence.

Use the opt-in `srca-nav`, `srca-footer`, `srca-surface-blue`, table, field,
chart, legend, list, and loading classes where those components are needed.
The three chart tokens are `--chart-1`, `--chart-2`, and `--chart-3`; provide
legible labels and do not rely on color alone. Wrap wide tables in
`srca-table-wrap` for scrolling on narrow screens. A blue surface uses navy
primary buttons. Existing site-specific styles continue to take precedence
until a page explicitly adopts the shared components.
