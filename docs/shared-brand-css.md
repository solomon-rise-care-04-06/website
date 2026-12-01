# Shared SR&C brand CSS

These files are prepared as opt-in building blocks. They are not linked into the
existing website yet, so adding them does not change its appearance. The local
website design supplied by the brand owner takes precedence over the earlier
standalone brand CSS: in particular, buttons use the site's small-radius corners,
hunter green at rest, and navy on hover. Page-specific layouts remain in their
own site styles.

Load `/css/tokens.css` before `/css/components.css`. The public site and admin
may also load `/css/fonts.css`; the field app should omit fonts.css and use its
system font stack. The font files are self-hosted in `public/fonts/`, with the
Nunito Sans license. Applying a component class is deliberate: loading the
files does not automatically restyle existing markup.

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
