import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { activeAccountButton, openAccountMenu } from '@mindroom/e2e/auth';
import {
  composer,
  mentionHelper,
  routeClientConfig,
  showPath,
  signIn,
  type AgentStack,
} from '@mindroom/e2e/agentStack';
import { sendRoomMessage, setAccountData } from '@mindroom/e2e/matrix';
import type { StatusState } from '../src/status';

const fixture = () =>
  `/e2e-plugins/${encodeURIComponent(test.info().project.name)}/e2e/fixtures/layout.html`;

test('a long RTL note and its real SDK editor fit a zoomed phone in dark appearance', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 320, height: 650 },
    timezoneId: 'America/Los_Angeles',
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    await page.goto(`${fixture()}?theme=dark&language=ar`);
    await page.addStyleTag({ content: 'html { font-size: 150% !important; }' });
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.locator('html')).toHaveAttribute('data-theme-kind', 'dark');
    await expect(page.getByRole('button', { name: 'تراجع' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320
    );
    const edit = page.getByRole('button', { name: 'تعديل', exact: true });
    await edit.tap();
    const text = page.getByRole('textbox', { name: 'حالة لوكلائك' });
    await expect(text).toBeFocused();
    await text.press('Home');
    await expect(text).toBeFocused();
    await page.getByRole('button', { name: 'الليلة' }).tap();
    await expect(page.getByText(/^تُمسح في/)).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320
    );
    await text.press('Escape');
    await expect(text).toHaveCount(0);
    await expect(edit).toBeFocused();
  } finally {
    await context.close();
  }
});

test('a light desktop status card preserves long text and keyboard editing', async ({ page }) => {
  await page.goto(`${fixture()}?theme=light`);
  const card = page.getByRole('region', { name: 'Right now' });
  await expect(card).toContainText('Metaphors'.repeat(14));
  expect(
    await card.locator('p').evaluateAll((nodes) =>
      nodes.map((node) => {
        const { marginBlockStart, marginBlockEnd } = getComputedStyle(node);
        return [marginBlockStart, marginBlockEnd];
      })
    )
  ).toEqual([
    ['0px', '0px'],
    ['0px', '0px'],
    ['0px', '0px'],
  ]);
  const undo = card.getByRole('button', { name: 'Undo', exact: true });
  await undo.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(card.getByRole('button', { name: 'Clear', exact: true })).toBeFocused();
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.focus();
  await page.keyboard.press('Enter');
  const text = page.getByRole('textbox', { name: 'Status for your agents' });
  await expect(text).toBeFocused();
  await page.getByRole('button', { name: 'Custom end time' }).click();
  await expect(page.getByLabel('Custom end time', { exact: true })).toBeVisible();
});

// This optional spec needs a disposable stack with an eligible helper model and a test room fixture.
const pairedStack = process.env.E2E_RIGHT_NOW_STACK;
const pairedRooms = process.env.RIGHT_NOW_FIXTURE;
test('a paired account changes status across devices and keeps its receipt on the originating reply', async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(!pairedStack || !pairedRooms, 'Requires the disposable paired stack and room fixture.');
  if (!pairedStack || !pairedRooms) return;
  test.setTimeout(750_000);
  const stack = JSON.parse(readFileSync(pairedStack, 'utf8')) as AgentStack;
  const configurePage = (target: typeof page) =>
    routeClientConfig(target, stack, { computers: { apiUrl: stack.apiUrl } });
  const leaf = (target: typeof page) => activeAccountButton(target).getByTitle('Status active');
  const status = (target: typeof page) => target.getByRole('region', { name: 'Right now' });
  const note = 'Use sketches when you explain.';
  const next = 'Start with a single example.';
  await setAccountData(
    stack.homeserver,
    stack.tester.accessToken,
    stack.tester.userId,
    'io.mindroom.settings',
    {
      enabledPlugins: ['right-now'],
    }
  );
  await configurePage(page);
  await signIn(page, stack);
  await openAccountMenu(page);
  await expect(status(page)).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Audience and models' }).click();
  await page.getByRole('checkbox', { name: /^Helper\b/i }).check();
  await page.getByRole('button', { name: 'Save audience' }).click();
  await expect(page.getByRole('switch', { name: 'Let agents set my status' })).toBeEnabled();
  await page.getByRole('button', { name: 'Set a status' }).click();
  await page.getByRole('textbox', { name: 'Status for your agents' }).fill(note);
  await page.getByRole('button', { name: 'Tonight', exact: true }).click();
  await expect(page.getByText(/^Clears at /)).toBeVisible();
  await page.getByRole('button', { name: 'Save status' }).click();
  await expect(leaf(page)).toBeVisible();
  await page.keyboard.press('Escape');

  const desktopZone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const phone = await browser.newContext({
    baseURL,
    timezoneId: desktopZone === 'Asia/Tokyo' ? 'America/Los_Angeles' : 'Asia/Tokyo',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const second = await phone.newPage();
    await configurePage(second);
    await signIn(second, stack);
    await openAccountMenu(second);
    await expect(status(second)).toContainText(note);
    const card = status(second);
    const settings = second.getByRole('menuitem', { name: 'Settings', exact: true });
    const settingsNode = await settings.elementHandle();
    expect(
      await card.evaluate(
        (node, action) =>
          !!(node.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING),
        settingsNode
      )
    ).toBe(true);
    const edit = card.getByRole('button', { name: 'Edit' });
    await edit.tap();
    const draft = second.getByRole('textbox', { name: 'Status for your agents' });
    await expect(draft).toBeFocused();
    await draft.fill('A phone draft that will not be saved');
    await draft.press('ArrowLeft');
    await expect(draft).toBeFocused();
    await draft.press('Escape');
    await expect(draft).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(card).toContainText(note);
    await second.getByRole('button', { name: 'Audience and models' }).tap();
    const phoneZone = second.getByRole('button', { name: /^Use .* for chat times$/ });
    await phoneZone.tap();
    await expect(phoneZone).toHaveCount(0);
    await card.getByRole('button', { name: 'Clear', exact: true }).tap();
    await expect(leaf(second)).toHaveCount(0);
  } finally {
    await phone.close();
  }
  await expect(leaf(page)).toHaveCount(0, { timeout: 25_000 });

  const { rooms } = JSON.parse(readFileSync(pairedRooms, 'utf8')) as { rooms: { helper: string } };
  const roomId = rooms.helper;
  const { homeserver, tester } = stack;
  const roomPath = `/home/${encodeURIComponent(roomId)}`;
  await showPath(page, roomPath);
  await expect(composer(page)).toBeVisible({ timeout: 60_000 });
  const waitForUndoableState = (matches: (state: StatusState) => boolean) =>
    page.waitForResponse(
      async (response) => {
        if (!response.ok() || new URL(response.url()).pathname !== '/api/plugins/right-now/state')
          return false;
        const state = (await response.json()) as StatusState;
        return state.canUndo === true && matches(state);
      },
      { timeout: 180_000 }
    );
  const delivered = waitForUndoableState(
    (state) =>
      state.status?.text === next && state.receipt?.roomId === roomId && state.receipt.canUndo
  );
  await mentionHelper(page, stack, `Set my status to “${next}” for 30 minutes.`);
  const { receipt } = (await (await delivered).json()) as StatusState;
  if (!receipt) throw new Error('No receipt for the completed status change.');
  if (receipt.threadId)
    await showPath(page, `${roomPath}?threadId=${encodeURIComponent(receipt.threadId)}`);
  await expect(status(page)).toContainText(next, { timeout: 60_000 });

  // Put an actual client route on either side of Back; no reload and no synthetic popstate for Back itself.
  const lobbyPath = `/home/${encodeURIComponent(stack.rooms.lobby)}`;
  const receiptPath = receipt.threadId
    ? `${roomPath}?threadId=${encodeURIComponent(receipt.threadId)}`
    : roomPath;
  await showPath(page, lobbyPath);
  await expect(composer(page)).toBeVisible();
  await showPath(page, receiptPath);
  await status(page).getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit status' });
  const receiptDraft = dialog.getByRole('textbox', { name: 'Status for your agents' });
  await expect(receiptDraft).toBeFocused();
  const retained = 'Keep this draft after Back.';
  await receiptDraft.fill(retained);
  await page.goBack();
  await expect(page).toHaveURL(new URL(lobbyPath, page.url()).href);
  await expect(composer(page)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.goForward();
  await expect(status(page)).toContainText(next);
  await expect(dialog).toHaveCount(0);
  await openAccountMenu(page);
  const accountCard = page
    .getByTestId('right-now-account-controls')
    .getByRole('region', { name: 'Right now' });
  await expect(accountCard.getByRole('button', { name: 'Clear', exact: true })).toBeEnabled();
  await expect(accountCard.getByRole('button', { name: 'Extend 1h' })).toBeEnabled();
  await expect(accountCard.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await accountCard.getByRole('button', { name: 'Resume status draft' }).click();
  const resumed = accountCard.getByRole('textbox', { name: 'Status for your agents' });
  await expect(resumed).toBeFocused();
  await expect(resumed).toHaveValue(retained);
  await resumed.press('Escape');
  await expect(accountCard).toContainText(next);
  await page.keyboard.press('Escape');

  await sendRoomMessage(homeserver, tester.accessToken, roomId, {
    msgtype: 'm.text',
    body: 'Thank you.',
    ...(receipt.threadId && {
      'm.relates_to': {
        rel_type: 'm.thread',
        event_id: receipt.threadId,
        is_falling_back: true,
        'm.in_reply_to': { event_id: receipt.eventId },
      },
    }),
  });
  await expect(page.getByText('Status updated', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(status(page)).toHaveCount(0);
  await showPath(page, lobbyPath);
  await expect(page.getByText('Status updated', { exact: true })).toHaveCount(0);
  await expect(leaf(page)).toBeVisible();

  await showPath(page, roomPath);
  const cleared = waitForUndoableState((state) => state.status === null);
  await mentionHelper(page, stack, 'Clear my status.');
  await cleared;
  await showPath(page, lobbyPath);
  await openAccountMenu(page);
  await expect(accountCard.getByRole('button', { name: 'Set a status' })).toBeVisible();
  await page.getByRole('button', { name: 'Audience and models' }).click();
  const helper = page.getByRole('checkbox', { name: /^Helper\b/i });
  await expect(helper).toBeChecked();
  await helper.uncheck();
  const useDeviceZone = page.getByRole('button', { name: /^Use .* for chat times$/ });
  await useDeviceZone.click();
  await expect(useDeviceZone).toHaveCount(0);
  await expect(helper).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Save audience' })).toBeVisible();
  await accountCard.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(accountCard).toContainText(next);
  await expect(page).toHaveURL(new URL(lobbyPath, page.url()).href);
  await expect(leaf(page)).toBeVisible();
  await expect(accountCard.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
});
