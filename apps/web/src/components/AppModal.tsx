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
export function Modal({ scrollBehavior = 'inside', ...props }: ModalProps) {
  return <HeroModal scrollBehavior={scrollBehavior} {...props} />;
}
