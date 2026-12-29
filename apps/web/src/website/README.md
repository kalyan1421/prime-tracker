# Website editor

The public website's admin panel, moved here from `PrimeDevelopers-web` (`apps/web/src/admin`)
in December 2026. The website keeps the data and every saving rule on its server; these are the
screens. `apps/api/src/modules/website-admin` passes their requests on.

- `admin/` the screens. `components/` and `lib/` what the screens share with the website.
- It is JavaScript because it was moved, not rewritten: the saving code (`unitsStore`, `capStore`,
  `coversStore`, `sectionStore`, `propertyPayload`, `unitChecks`) is the code that had been live.
  `pages/WebsitePage.tsx` is the typed entry.
- `components/FeaturedProperty` and `components/floorplan/ModelViewer` are copies of what visitors
  see. If the website's change, copy them again, or the preview here stops being true.
- Colours named `site-*` belong to the website and appear only in those two previews.
- An editor without `website:manage` is not sent hidden prices or private names. A unit then has a
  `withheld` note naming those fields; `admin/withheld.js` is the only code that changes it.
