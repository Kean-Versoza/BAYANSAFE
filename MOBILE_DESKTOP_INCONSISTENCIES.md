# Mobile vs Desktop Inconsistencies (BAYANSAFE-web)

Saved for later review. Items found during the mobile/desktop polish pass.

## Resolved
- ~~1. Leaderboard table on mobile~~ — fixed: responsive card layout (5 cards/page on mobile).
- ~~4. Skeleton nav tabs~~ — fixed: mobile skeleton paints only the hamburger button.

## Remaining
2. **Brand logo z-index on register** — Desktop 145, mobile 1. Intentional (behind drawer on mobile), but inconsistent with Account/Help which use 9999 on mobile. If the register form should also let the logo stay in front, raise it.

3. **Admin dashboard** — Filters/search and swipe actions are mobile-only (`.admin-mobile-only` / `.admin-desktop-only`). Verify both views have feature parity (delete, mark read/unread).

5. **Footer links** — Mobile wraps after "About us" with a line break; desktop is inline. Intentional.

6. **About page team lists** — Separate desktop/mobile lists with different ordering. Intentional.

7. **Legal pages** — In-panel back button hidden on mobile (top back button remains). Consistent with register.

8. **Help/Account forms** — Centered on desktop, top-aligned on mobile (after recent tweaks). Verify both look right.

9. **Pull-to-refresh** — Mobile only (touch events). Desktop unaffected. Good.

## To fix later
- Align register logo z-index with account/help if needed.
- Verify admin dashboard feature parity across views.
