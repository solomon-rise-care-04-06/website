# SR&C branding hub

Start here for the logo, brand guide, website design reference, and CSS. The files in this folder are the handoff materials copied from the INTEX BRANDING folder.

## Visual guides

- [Brand master page (PDF)](SRCA-brand-master.pdf) — palette, typography sizes, and color options.
- [Website design system master (image)](SRCA-design-system-master.png) — website components and visual rules.
- [Editable brand master (SVG)](SRCA-brand-master.svg) and [PNG](SRCA-brand-master.png).
- [Brand decisions and logo usage](Solomon-Rise-and-Care-logos/Brand-decisions.md). Some notes predate the newer master page, including the note saying exact type sizes are unfinished.

## Logo files

- [All editable sources and SVG, PNG, and PDF exports](Solomon-Rise-and-Care-logos/).
- [Downloadable logo package (ZIP)](Solomon-Rise-and-Care-logo-package.zip).
- [Logo package instructions and font license](Solomon-Rise-and-Care-logos/README.txt).

## Website CSS — current source of truth

- [Colors, typography scale, spacing, and other tokens](../../public/css/tokens.css).
- [Shared buttons, typography, forms, tables, cards, and other components](../../public/css/components.css).
- [Nunito Sans font definitions](../../public/css/fonts.css) — optional for the public site and admin; field app can skip it.
- [Public website styles](../../public/css/public-site.css).
- [Instructions for using the shared CSS](../shared-brand-css.md).

### Form controls

On the donor site, admin site, and field app, focused text fields, text areas, and dropdowns keep their resting background and use a 2 px navy underline inside the control. Use a heavier bottom border in forced-colors mode.

Date and time field text uses brand navy (`#102A43`), including the browser's placeholder in an empty field. The shared components stylesheet applies this rule.

The CSS in `public/css` is the code used by the project. The original `srca-brand-system.css` and `website-css` folder here are handoff copies kept for reference, not a second source of truth.

## Other handoff notes

- [Public site content checklist](../public-site-content-checklist.md).
- The Nunito Sans font has a separate open-source license, included with the font. The brief specifies that SRCA owns the logo and brand.
