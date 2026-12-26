import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

const DB_HELPER_PATH = path.resolve(process.cwd(), 'tests/e2e/db-helper.mjs');

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const ORG_EMAIL = `e2e-org-${runId}@stagecraft.local`;
const ORG_PASSWORD = 'E2eOrgPassword!123';
const CUST_A_EMAIL = `e2e-cust-a-${runId}@stagecraft.local`;
const CUST_A_PASSWORD = 'E2eCustAPassword!123';
const CUST_B_EMAIL = `e2e-cust-b-${runId}@stagecraft.local`;
const CUST_B_PASSWORD = 'E2eCustBPassword!123';

const VENUE_NAME = `E2E Hall ${runId}`;
const EVENT_TITLE = `E2E Symphony ${runId}`;
const EVENT_SLUG = `e2e-symphony-${runId}`;

const createdEmails = [ORG_EMAIL, CUST_A_EMAIL, CUST_B_EMAIL];
let createdShowtimeId: string | null = null;
let seatMapUrl = '';
let heldBookingId = '';

let orgContext: BrowserContext;
let orgPage: Page;
let custAContext: BrowserContext;
let custAPage: Page;
let custBContext: BrowserContext;
let custBPage: Page;

function runDbHelper<T>(action: string, payload: Record<string, unknown>): T {
  const stdout = execFileSync(
    process.execPath,
    [DB_HELPER_PATH, action, JSON.stringify(payload)],
    { encoding: 'utf8' },
  );
  return JSON.parse(stdout.trim()) as T;
}

async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

async function openSeatMapViaSpa(page: Page, eventTitle: string): Promise<void> {
  await page.getByRole('link', { name: /Stagecraft/i }).click();
  await page.getByPlaceholder(/Search/i).fill(eventTitle);
  await expect(page.getByRole('heading', { name: eventTitle })).toBeVisible();
  await page.getByRole('link', { name: /View Programme & Showtimes/i }).first().click();
  await page.getByRole('link', { name: /Select Seats on Floorplan/i }).click();
}

test.describe.serial('StageCraft M6.4C — End-to-End Scenarios', () => {
  test.beforeAll(async ({ browser }) => {
    // Seed 1 organizer + 2 customers directly in PostgreSQL so test setup does not
    // consume the API's default auth IP rate-limit budget (10 req / 15 min).
    runDbHelper('provision-organizer', {
      name: 'E2E Organizer',
      email: ORG_EMAIL,
      password: ORG_PASSWORD,
    });
    runDbHelper('create-customer', {
      name: 'E2E Customer A',
      email: CUST_A_EMAIL,
      password: CUST_A_PASSWORD,
    });
    runDbHelper('create-customer', {
      name: 'E2E Customer B',
      email: CUST_B_EMAIL,
      password: CUST_B_PASSWORD,
    });

    orgContext = await browser.newContext();
    orgPage = await orgContext.newPage();
    custAContext = await browser.newContext();
    custAPage = await custAContext.newPage();
    custBContext = await browser.newContext();
    custBPage = await custBContext.newPage();
  });

  test.afterAll(async () => {
    await Promise.all([
      orgContext?.close(),
      custAContext?.close(),
      custBContext?.close(),
    ]);
    // Deletes strictly the records owned by this run's unique emails (no TRUNCATE).
    runDbHelper('cleanup', { emails: createdEmails });
  });

  test('A: organizer creates venue, generates seats, creates event & showtime, publishes, and event appears publicly', async () => {
    await loginViaUi(orgPage, ORG_EMAIL, ORG_PASSWORD);

    // Navigate to Venues & create a venue
    await orgPage.getByRole('link', { name: 'Organizer', exact: true }).click();
    await orgPage.getByRole('link', { name: 'Venues', exact: true }).first().click();
    await orgPage.getByRole('button', { name: 'New Venue' }).first().click();
    await orgPage.getByLabel('Venue Name').fill(VENUE_NAME);
    await orgPage.getByLabel('City').fill('Bengaluru');
    await orgPage.getByLabel('Address').fill('42 E2E Boulevard, Bengaluru');
    await orgPage.getByRole('button', { name: 'Create Venue' }).click();
    await expect(orgPage.getByRole('cell', { name: VENUE_NAME })).toBeVisible();

    // Open Venue Builder and generate seats (8 seats: Orchestra rows A,B x 4)
    await orgPage
      .getByRole('row', { name: new RegExp(VENUE_NAME) })
      .getByRole('button', { name: 'Build Seats' })
      .click();
    await orgPage.getByLabel(/Rows \(comma-separated\)/).fill('A, B');
    await orgPage.getByLabel('Seats per Row').fill('4');
    await orgPage.getByLabel(/Aisle After Seat/).fill('2');
    await orgPage.getByLabel(/Accessible Seats/).fill('A-1');
    await orgPage.getByRole('button', { name: 'Generate Seat Layout' }).click();
    await expect(orgPage.getByText('Generated 8 physical seats')).toBeVisible();

    // Create Draft Event
    await orgPage.getByRole('link', { name: 'Events', exact: true }).click();
    await orgPage.getByRole('button', { name: 'New Event' }).click();
    await orgPage.getByLabel('Event Title').fill(EVENT_TITLE);
    await orgPage.getByLabel('Category').fill('Classical');
    await orgPage.getByLabel('Slug (optional)').fill(EVENT_SLUG);
    await orgPage.getByLabel('Description').fill('Automated Playwright E2E test event.');
    await orgPage.getByRole('button', { name: 'Create Draft Event' }).click();
    await expect(orgPage.getByRole('cell', { name: EVENT_TITLE })).toBeVisible();

    // Open Event Detail, add Showtime, and Publish
    await orgPage
      .getByRole('row', { name: new RegExp(EVENT_TITLE) })
      .getByRole('button', { name: 'Showtimes' })
      .click();
    await orgPage.getByRole('button', { name: 'Add Showtime' }).click();
    await orgPage.getByLabel('Start Date & Time').fill('2028-06-15T19:00');
    await orgPage.getByLabel('Orchestra').fill('1500');
    await orgPage.getByRole('button', { name: 'Create Showtime' }).click();
    await expect(orgPage.getByText('Showtime created with 8 seats')).toBeVisible();

    const idsAfterShow = runDbHelper<{
      venueId: string | null;
      eventId: string | null;
      showtimeId: string | null;
    }>('find-ids', { venueName: VENUE_NAME, eventSlug: EVENT_SLUG });
    createdShowtimeId = idsAfterShow.showtimeId;
    expect(createdShowtimeId).toBeTruthy();
    seatMapUrl = `/events/${EVENT_SLUG}/shows/${createdShowtimeId}/seats`;

    await orgPage.getByRole('button', { name: 'Publish Event' }).click();
    await orgPage.getByRole('button', { name: 'Confirm Publish' }).click();
    await expect(orgPage.getByText('Event published!')).toBeVisible();

    // Verify event appears in public discovery via SPA link (preserves in-memory JWT)
    await orgPage
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Programme' })
      .click();
    await orgPage.getByPlaceholder(/Search/i).fill(EVENT_TITLE);
    await expect(orgPage.getByRole('heading', { name: EVENT_TITLE })).toBeVisible();
  });

  test('B: customer selects available seat, creates atomic hold, and reaches checkout summary', async () => {
    await loginViaUi(custAPage, CUST_A_EMAIL, CUST_A_PASSWORD);
    await openSeatMapViaSpa(custAPage, EVENT_TITLE);

    const seatA1 = custAPage.getByRole('button', { name: /Row A, Seat 1,.*Available/ });
    await expect(seatA1).toBeVisible();
    await seatA1.click();

    await custAPage.getByRole('button', { name: /Hold Seats/i }).click();
    await expect(custAPage.getByText(/Active Reservation Hold/i)).toBeVisible();
    await expect(custAPage.getByText(/Hold expires in/i)).toBeVisible();

    const proceedLink = custAPage.getByRole('link', { name: /Proceed to Payment/i });
    await expect(proceedLink).toBeVisible();
    const href = await proceedLink.getAttribute('href');
    const match = href ? /\/bookings\/([^/]+)\/checkout/.exec(href) : null;
    expect(match?.[1]).toBeTruthy();
    heldBookingId = match![1];

    // Razorpay external checkout iframe cannot be safely automated without live user input.
    // We verify the checkout page loads authoritative booking summary & INR amount.
    await proceedLink.click();
    await expect(custAPage.getByText('Secure Checkout')).toBeVisible();
    await expect(custAPage.getByRole('heading', { name: EVENT_TITLE })).toBeVisible();
    await expect(custAPage.getByText('₹1,500').first()).toBeVisible();
    await expect(custAPage.getByRole('button', { name: /Pay with Razorpay/i })).toBeVisible();
  });

  test('C: two-browser realtime seat availability updates HELD and AVAILABLE without reload', async () => {
    await loginViaUi(custBPage, CUST_B_EMAIL, CUST_B_PASSWORD);

    await Promise.all([
      openSeatMapViaSpa(custAPage, EVENT_TITLE),
      openSeatMapViaSpa(custBPage, EVENT_TITLE),
    ]);

    // Ensure both clients joined the live showtime room
    await expect(custAPage.getByText('Live', { exact: true })).toBeVisible();
    await expect(custBPage.getByText('Live', { exact: true })).toBeVisible();

    // Customer A selects and holds Row A, Seat 2
    const seatA2OnA = custAPage.getByRole('button', { name: /Row A, Seat 2,.*Available/ });
    await seatA2OnA.click();
    await custAPage.getByRole('button', { name: /Hold Seats/i }).click();
    await expect(custAPage.getByText(/Active Reservation Hold/i)).toBeVisible();

    // Customer B sees Row A, Seat 2 flip to Held automatically WITHOUT reloading
    const seatA2HeldOnB = custBPage.getByRole('button', { name: /Row A, Seat 2,.*Held/ });
    await expect(seatA2HeldOnB).toBeVisible();
    await expect(seatA2HeldOnB).toHaveAttribute('aria-disabled', 'true');

    // Capture Customer A's booking ID and release it on /bookings/:bookingId
    const href = await custAPage
      .getByRole('link', { name: /Proceed to Payment/i })
      .getAttribute('href');
    const bookingA2Id = /\/bookings\/([^/]+)\/checkout/.exec(href ?? '')?.[1];
    expect(bookingA2Id).toBeTruthy();

    await custAPage
      .getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'My Bookings' })
      .click();
    await custAPage
      .getByRole('listitem')
      .filter({ hasText: bookingA2Id! })
      .getByRole('link', { name: 'View Details' })
      .click();
    await custAPage.getByRole('button', { name: 'Release Hold' }).click();
    await custAPage.getByRole('button', { name: 'Confirm Release' }).click();
    await expect(custAPage.getByText(/Hold released/i)).toBeVisible();

    // Customer B sees Row A, Seat 2 return to Available automatically WITHOUT reloading
    await expect(custBPage.getByRole('button', { name: /Row A, Seat 2,.*Available/ })).toBeVisible();
  });

  test('D: organizer monitor shows booking activity and updates live on new customer hold', async () => {
    await orgPage.getByRole('link', { name: 'Organizer', exact: true }).click();
    await orgPage.getByRole('link', { name: 'Events', exact: true }).click();
    await orgPage
      .getByRole('row', { name: new RegExp(EVENT_TITLE) })
      .getByRole('button', { name: 'Showtimes' })
      .click();
    await orgPage.getByRole('button', { name: 'Monitor' }).click();

    // Verify Live pill, initial KPIs, and PII-free ledger
    await expect(orgPage.getByText('Live', { exact: true })).toBeVisible();
    await expect(orgPage.getByText(heldBookingId)).toBeVisible();
    await expect(orgPage.getByText('CANCELLED')).toBeVisible();
    await expect(orgPage.getByText(CUST_A_EMAIL)).toHaveCount(0);

    // Customer A holds Row A, Seat 3 in second browser context
    await openSeatMapViaSpa(custAPage, EVENT_TITLE);
    await custAPage.getByRole('button', { name: /Row A, Seat 3,.*Available/ }).click();
    await custAPage.getByRole('button', { name: /Hold Seats/i }).click();
    await expect(custAPage.getByText(/Active Reservation Hold/i)).toBeVisible();

    const href = await custAPage
      .getByRole('link', { name: /Proceed to Payment/i })
      .getAttribute('href');
    const newHoldId = /\/bookings\/([^/]+)\/checkout/.exec(href ?? '')?.[1];
    expect(newHoldId).toBeTruthy();

    // Organizer monitor automatically receives seats:updated and displays the new booking ref
    await expect(orgPage.getByText(newHoldId!)).toBeVisible();
  });
});
