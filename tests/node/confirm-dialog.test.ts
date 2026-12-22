import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ConfirmDialog, {
  reduceConfirmDialogKey,
  restoreConfirmDialogFocus,
} from "../../components/ui/ConfirmDialog";
import type { ConfirmDialogProps } from "../../components/ui/ConfirmDialog";

const ROOT = process.cwd();
const noop = () => {};

function render(overrides: Partial<ConfirmDialogProps> = {}) {
  return renderToStaticMarkup(
    createElement(ConfirmDialog, {
      open: true,
      title: "Clear your sent messages?",
      description: "Only this device is affected.",
      confirmLabel: "Clear sent",
      cancelLabel: "Cancel",
      onConfirm: noop,
      onCancel: noop,
      ...overrides,
    })
  );
}

// ── Keyboard reducer ────────────────────────────────────────────────────────

test("Escape cancels the dialog", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Escape", { activeIndex: 0, focusableCount: 2 }),
    { type: "cancel" }
  );
});

test("Escape is ignored while the confirm action is busy", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Escape", { activeIndex: 0, focusableCount: 2, busy: true }),
    { type: "none" }
  );
});

test("Tab on the last focusable wraps to the first", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { activeIndex: 1, focusableCount: 2 }),
    { type: "focus", index: 0 }
  );
});

test("Shift+Tab on the first focusable wraps to the last", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { shiftKey: true, activeIndex: 0, focusableCount: 2 }),
    { type: "focus", index: 1 }
  );
});

test("Tab and Shift+Tab pull focus back in when it escaped the dialog", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { activeIndex: -1, focusableCount: 3 }),
    { type: "focus", index: 0 }
  );
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { shiftKey: true, activeIndex: -1, focusableCount: 3 }),
    { type: "focus", index: 2 }
  );
});

test("Tab between middle focusables keeps native browser order", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { activeIndex: 1, focusableCount: 3 }),
    { type: "none" }
  );
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { shiftKey: true, activeIndex: 1, focusableCount: 3 }),
    { type: "none" }
  );
});

test("Tab with no focusable elements and unrelated keys do nothing", () => {
  assert.deepEqual(
    reduceConfirmDialogKey("Tab", { activeIndex: -1, focusableCount: 0 }),
    { type: "none" }
  );
  assert.deepEqual(
    reduceConfirmDialogKey("Enter", { activeIndex: 0, focusableCount: 2 }),
    { type: "none" }
  );
});

// ── Focus restore ───────────────────────────────────────────────────────────

test("restoreConfirmDialogFocus returns focus to the opener", () => {
  const calls: unknown[] = [];
  const opener = { isConnected: true, focus: (options?: unknown) => calls.push(options) };
  assert.equal(restoreConfirmDialogFocus(opener), true);
  assert.deepEqual(calls, [{ preventScroll: true }]);
});

test("restoreConfirmDialogFocus skips an opener removed from the page", () => {
  let focused = false;
  const opener = { isConnected: false, focus: () => { focused = true; } };
  assert.equal(restoreConfirmDialogFocus(opener), false);
  assert.equal(focused, false);
  assert.equal(restoreConfirmDialogFocus(null), false);
});

// ── Rendered markup ─────────────────────────────────────────────────────────

test("closed dialog renders nothing", () => {
  assert.equal(render({ open: false }), "");
});

test("open dialog is a labelled modal alertdialog", () => {
  const html = render();
  assert.match(html, /role="alertdialog"/);
  assert.match(html, /aria-modal="true"/);

  const labelledBy = html.match(/aria-labelledby="([^"]+)"/)?.[1];
  const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(labelledBy && describedBy);
  assert.match(html, new RegExp(`<h2 id="${labelledBy}"[^>]*>Clear your sent messages\\?</h2>`));
  assert.match(html, new RegExp(`id="${describedBy}"[^>]*>Only this device is affected\\.`));
});

test("dialog without a description omits aria-describedby", () => {
  assert.doesNotMatch(render({ description: undefined }), /aria-describedby/);
});

test("cancel is marked as the initial focus target and danger tone styles confirm", () => {
  const html = render({ tone: "danger" });
  assert.match(html, /<button[^>]*data-confirm-dialog-cancel=""[^>]*>Cancel<\/button>/);
  assert.match(html, /<button[^>]*btn-danger[^>]*>Clear sent<\/button>/);
});

test("busy dialog disables cancel and marks confirm busy", () => {
  const html = render({ busy: true });
  assert.match(html, /<button[^>]*disabled=""[^>]*data-confirm-dialog-cancel=""/);
  assert.match(html, /aria-busy="true"/);
});

// ── Integration ─────────────────────────────────────────────────────────────

test("UI index export points at an existing ConfirmDialog module", () => {
  const index = readFileSync(join(ROOT, "components/ui/index.ts"), "utf8");
  assert.match(index, /export \{ default as ConfirmDialog \} from "\.\/ConfirmDialog";/);
  assert.ok(existsSync(join(ROOT, "components/ui/ConfirmDialog.tsx")));
});

test("clearing chat messages uses ConfirmDialog instead of window.confirm", () => {
  const panel = readFileSync(join(ROOT, "components/xmtp/VsXmtpPanel.tsx"), "utf8");
  assert.doesNotMatch(panel, /window\.confirm/);
  assert.match(panel, /<ConfirmDialog[\s\S]*onConfirm=\{handleClearMyMessages\}/);
  assert.match(panel, /onClick=\{requestClearMyMessages\}/);

  const en = JSON.parse(readFileSync(join(ROOT, "messages/en.json"), "utf8"));
  for (const key of ["clearMyMessagesConfirm", "clearMyMessagesConfirmTitle", "clearMyMessagesConfirmAction"]) {
    assert.equal(typeof en.xmtpVs[key], "string", key);
  }
  assert.equal(typeof en.common.cancel, "string");
});
