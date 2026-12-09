import { Modal as HeroModal, type ModalProps } from '@heroui/react';

/**
 * The app's dialog. Use this instead of HeroUI's Modal directly.
 *
 * HeroUI's default (`scrollBehavior="normal"`) scrolls the whole dialog inside a
 * vertically-centred wrapper. A form taller than the window is then centred with its top
 * above the screen, and the top can't be scrolled to: Add Lease opened with 421px of its
 * header and first fields off-screen, and Add Sale lost its Save button once a few payment
 * rows were added (UI audit, 8 Dec 2026). 77 of the 115 dialogs had that default.
 *
 * `inside` caps the dialog to the window and scrolls only the body, so the title and the
 * Cancel/Save footer always stay on screen. A caller can still pass another value.
 */
export function Modal({ scrollBehavior = 'inside', classNames, ...props }: ModalProps) {
  // A body that scrolls shows a soft shade at the edge with more below (or above). Without
  // it a form could end cleanly on screen with fields still hidden: New Update's "Where is
  // this?" sat below the fold with nothing to say so (second audit, 9 Dec 2026).
  const body = scrollBehavior === 'inside'
    ? ['modal-scroll-shade', classNames?.body].filter(Boolean).join(' ')
    : classNames?.body;
  return <HeroModal scrollBehavior={scrollBehavior} classNames={{ ...classNames, body }} {...props} />;
}
