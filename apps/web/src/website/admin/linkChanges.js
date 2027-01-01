/** The banner links that differ between what is saved and what is about to be. */
export const linkChanges = (saved, edited) =>
  [
    ['ctaHref', 'Main button'],
    ['secondaryHref', 'Second button'],
  ]
    .map(([key, label]) => ({ label, from: String(saved?.[key] ?? '').trim(), to: String(edited?.[key] ?? '').trim() }))
    .filter(({ from, to }) => from !== to)
