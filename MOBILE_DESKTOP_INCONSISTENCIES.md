# Mobile vs Desktop Inconsistencies (BAYANSAFE-web)

Saved for later review. Items found during the mobile/desktop polish pass.

1. **Leaderboard table on mobile** — 5 columns at 20% each with 1rem font may overflow/cram on narrow screens. No mobile-specific layout. Consider a card layout on mobile.

2. **Register page nav bar** — Mobile nav drawer (full-height sidebar) shows on `/register`. Logo is behind it (z-index 1) on mobile, which is correct, but the drawer's top padding assumes a logo above it. Verify the logo isn't clipped.

3. **Brand logo z-index on register** — Desktop 145, mobile 1. Intentional (behind drawer on mobile), but inconsistent with Account/Help which use 9999 on mobile. If the register form should also let the logo stay in front, raise it.

4. **Skeleton nav tabs** — Painted only on desktop (`window.innerWidth > 768`). Mobile shows no nav skeleton, which matches the hidden mobile nav pill. Consistent, but the mobile drawer isn't skeletonized.

5. **Admin dashboard** — Filters/search and swipe actions are mobile-only (`.admin-mobile-only` / `.admin-desktop-only`). Verify both views have feature parity (delete, mark read/unread).

6. **Footer links** — Mobile wraps after "About us" with a line break; desktop is inline. Intentional.

7. **About page team lists** — Separate desktop/mobile lists with different ordering. Intentional.

8. **Legal pages** — In-panel back button hidden on mobile (top back button remains). Consistent with register.

9. **Help/Account forms** — Centered on desktop, top-aligned on mobile (after recent tweaks). Verify both look right.

10. **Pull-to-refresh** — Mobile only (touch events). Desktop unaffected. Good.

## To fix later
- Make the leaderboard table responsive on mobile (card layout).
- Align register logo z-index with account/help if needed.
- Verify admin dashboard feature parity across views.
