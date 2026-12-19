# Milestone 1 Learning Notes — Stagecraft Frontend Foundation

This guide explains how the Stagecraft monorepo and frontend foundation work so you can confidently explain every file, architectural choice, and interaction.

---

## 1. What npm Workspaces Are
An **npm workspace** lets a single root `package.json` manage multiple sub-packages (`apps/api` and `apps/web`) in one repository:
- All dependencies are hoisted and locked together in a single root `package-lock.json`.
- Root scripts like `"dev": "npm run dev --workspace=@stagecraft/web"` delegate commands to a specific workspace.
- Right now, `@stagecraft/api` is a minimal placeholder; `@stagecraft/web` holds the React + Vite frontend.

## 2. How Vite Starts the React Application
1. Running `npm run dev` invokes `vite` inside `apps/web`.
2. Vite reads `apps/web/vite.config.ts`, which enables:
   - `@vitejs/plugin-react` (JSX transform + React Fast Refresh).
   - `@tailwindcss/vite` (Tailwind CSS v4 compilation).
3. Vite serves `apps/web/index.html` directly over HTTP using native ES Modules—no full bundle is needed during development, so updates appear almost instantaneously.

## 3. How React Mounts the Application
1. `apps/web/index.html` contains `<div id="root"></div>` and `<script type="module" src="/src/main.tsx"></script>`.
2. `src/main.tsx` imports `./styles/index.css` and calls `createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)`.
3. `src/app/App.tsx` renders `<RouterProvider router={router} />`.

## 4. How Routing Works
`src/app/router.tsx` uses `createBrowserRouter` from `react-router-dom`:
- `/` → `DiscoveryPage`
- `/events/:slug` → `EventDetailPage` (reads `:slug` via `useParams()`)
- `/events/:slug/shows/:showId/seats` → `SeatMapPage` (reads `:slug` and `:showId` via `useParams()`)

## 5. How Tailwind CSS v4 Is Configured
- We use Tailwind's official Vite plugin (`@tailwindcss/vite`) in `apps/web/vite.config.ts`—no `tailwind.config.js` or PostCSS boilerplate needed.
- `src/styles/index.css` starts with `@import "tailwindcss";` and defines `@theme` variables for our fonts (`--font-display`, `--font-sans`, `--font-mono`) and colors (`--color-alabaster`, `--color-charcoal`, `--color-vermilion`).

## 6. How Design Tokens Work
- `src/styles/tokens.css` defines CSS custom properties (`--sc-bg-canvas`, `--sc-ink-primary`, `--sc-accent`, `--sc-seat-available-bg`, etc.).
- Components reference these tokens (e.g., `bg-[var(--sc-bg-paper)]`) so changing a color or radius in `tokens.css` updates the entire app consistently.
- `@media (prefers-reduced-motion: reduce)` in `index.css` disables animations for users sensitive to motion.

## 7. How the Seat Map Is Represented in SVG
- `SeatMapCanvas.tsx` renders an architectural `<svg viewBox="0 0 720 560">` containing:
  - A `<defs><pattern id="held-hatch">...</pattern></defs>` for diagonal hatching on `HELD_BY_OTHERS` seats (ensuring colorblind safety).
  - The proscenium stage arc/banner, center aisle dashed guide, section headers with `₹` prices, and left/right row labels.
  - Each `SeatNode` from `mockSeatLayout.ts` is positioned at `(seat.x, seat.y)` using `transform="translate(x, y)"`.
  - Accessibility (`seat.isAccessible`) is an independent boolean property rendered as a blue `A` badge on the top-right corner of the seat, regardless of whether the seat is `AVAILABLE`, `HELD_BY_OTHERS`, or `BOOKED`.
- Zooming adjusts the wrapper container width (`${zoom * 100}%`) inside an `overflow-auto` viewport, keeping SVG vectors razor-sharp at any zoom level.

## 8. How React State Updates Selected Seats and Total Price
- `SeatMapPage.tsx` owns `selectedSeatIds: string[]`.
- `handleToggleSeat(seat)` checks `seat.status === 'AVAILABLE'`, toggles the seat ID in/out of `selectedSeatIds`, and enforces `MAX_SEATS_PER_SELECTION = 6` (setting `limitWarning = true` if exceeded).
- `selectedSeats` is derived via `seatMap.seats.filter((s) => selectedSeatIds.includes(s.id))`.
- `BookingSummaryRail.tsx` derives `totalMinor = selectedSeats.reduce((sum, s) => sum + s.priceMinor, 0)` and formats it with `formatINR(totalMinor)` (`Intl.NumberFormat('en-IN')`).
- Because `selectedSeats` and `totalMinor` are derived directly from `selectedSeatIds`, they can never go out of sync.

## 9. Five Most Important Files to Understand First
1. `apps/web/src/styles/tokens.css` — Stagecraft's visual language and semantic seat tokens.
2. `apps/web/src/data/types.ts` — Strongly typed data contracts mirroring our PostgreSQL domain (`priceMinor`, `currencyCode: 'INR'`, `isAccessible`).
3. `apps/web/src/features/discovery/DiscoveryPage.tsx` — Editorial layout, filtering (`useMemo`), and routing entry point.
4. `apps/web/src/features/seat-map/SeatMapPage.tsx` — State owner for seat selection, 6-seat cap, and summary coordination.
5. `apps/web/src/features/seat-map/SeatMapCanvas.tsx` — SVG coordinate system, keyboard accessibility (`Enter`/`Space`), and zoom controls.

## 10. Component Reference (Responsibilities, Props & State)
- **`PageShell` (`components/layout/PageShell.tsx`):** Wraps pages with `SiteHeader`, `<main>`, and `SiteFooter`. Props: `activeCity`, `children`.
- **`EditorialImage` (`components/ui/EditorialImage.tsx`):** Renders event photography with `loading="lazy"` and an `onError` fallback card. State: `failed: boolean`.
- **`DiscoveryPage` (`features/discovery/DiscoveryPage.tsx`):** Filters `MOCK_EVENTS` by city, category, and search query. State: `selectedCity`, `selectedCategory`, `searchQuery`.
- **`EventDetailPage` (`features/event-details/EventDetailPage.tsx`):** Displays event details and lets the user pick a showtime. State: `selectedShowId`.
- **`SeatMapPage` (`features/seat-map/SeatMapPage.tsx`):** Manages `selectedSeatIds`, `limitWarning`, and `prototypeNoticeVisible`.
- **`SeatMapCanvas` (`features/seat-map/SeatMapCanvas.tsx`):** Renders SVG seats and toolbar. Props: `seatMap`, `selectedSeatIds`, `onToggleSeat`. State: `zoom`, `inspectedSeat`.
- **`BookingSummaryRail` (`features/seat-map/BookingSummaryRail.tsx`):** Displays selected seats, empty state, INR total, and prototype hold button. Props: `selectedSeats`, `maxSeats`, `onRemoveSeat`, `onClearAll`, `onPrototypeHoldClick`, `prototypeNoticeVisible`.

## 11. Common Bugs & How to Debug Them
- **Bug 1: Seat map allows selecting `BOOKED` or `HELD_BY_OTHERS` seats.**
  - *Debug:* Check both `onClick` and `onKeyDown` handlers in `SeatMapCanvas.tsx` AND `handleToggleSeat` in `SeatMapPage.tsx` to ensure `seat.status === 'AVAILABLE'` is guarded in both UI and state logic.
- **Bug 2: Total price shows `NaN` or wrong ₹ amount.**
  - *Debug:* Verify `priceMinor` is in **paise** (e.g., `150000` for `₹1,500`) and `formatINR` divides by `100`.
- **Bug 3: Horizontal overflow on mobile when zooming the seat map.**
  - *Debug:* Ensure the `minWidth: '580px'` and `${zoom * 100}%` container lives *inside* an `overflow-auto` wrapper so scrolling stays contained within the seat map box rather than breaking the page width.
