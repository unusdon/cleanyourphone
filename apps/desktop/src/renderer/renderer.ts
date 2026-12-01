/**
 * The window.
 *
 * Deliberately dull: it holds a `Screen` from the view model and renders it.
 * Every decision — which screen, what the button says, which boxes are ticked —
 * is a pure function in `view-model.ts`, tested without a browser.
 */
import type { Plan, Progress } from '@cleanyourphone/core';
import type { DesktopApi } from '../shared/ipc.ts';
import { guideFor } from '../shared/usb-debugging.ts';
import {
  actionButton,
  confirmWarnings,
  describeProblem,
  describeResult,
  groupTickState,
  initialSelection,
  orderedGroupItems,
  progressFraction,
  toggle,
  toggleGroup,
  type Screen,
} from './view-model.ts';

declare global {
  interface Window {
    cleanYourPhone: DesktopApi;
  }
}

const api = window.cleanYourPhone;
const screenRoot = document.getElementById('screen') as HTMLElement;
const phoneLabel = document.getElementById('phone-label') as HTMLElement;
const footerNote = document.getElementById('footer-note') as HTMLElement;
const versionLabel = document.getElementById('version') as HTMLElement;

let screen: Screen = { kind: 'looking' };
let serial = '';
let showEverything = false;

/** Builds an element in one call, so render functions stay readable. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: {
    className?: string;
    text?: string;
    attrs?: Record<string, string>;
    children?: (Node | null)[];
  } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  // Always textContent, never innerHTML: catalogue text is data, and data never
  // becomes markup.
  if (options.text !== undefined) node.textContent = options.text;
  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    node.setAttribute(name, value);
  }
  for (const child of options.children ?? []) {
    if (child) node.append(child);
  }
  return node;
}

function setScreen(next: Screen): void {
  screen = next;
  render();
}

// ---------------------------------------------------------------- flows

async function refreshConnection(): Promise<void> {
  setScreen({ kind: 'looking' });
  const state = await api.connect();

  if (state.kind === 'problem') {
    if (state.problem.kind === 'several-phones') {
      setScreen({ kind: 'choose-phone', phones: state.problem.phones });
      return;
    }
    const described = describeProblem(state.problem);
    setScreen({
      kind: 'blocked',
      title: described.title,
      body: described.body,
      ...(described.guide ? { guide: described.guide } : {}),
      retry: described.retry,
    });
    return;
  }

  serial = state.phone.serial;
  setScreen({ kind: 'reading', phone: state.phone });

  try {
    const plan = await api.loadPlan(serial, showEverything);
    setScreen({
      kind: 'review',
      phone: state.phone,
      plan,
      selection: initialSelection(plan),
    });
  } catch (error) {
    setScreen({
      kind: 'blocked',
      title: 'Could not read your phone',
      body: error instanceof Error ? error.message : String(error),
      retry: true,
    });
  }
}

async function startRun(plan: Plan, selection: Set<string>, dryRun: boolean): Promise<void> {
  setScreen({
    kind: 'working',
    progress: { phase: 'preparing', done: 0, total: selection.size, message: 'Getting ready…' },
  });

  const stop = api.onProgress((progress: Progress) => {
    if (screen.kind === 'working') setScreen({ kind: 'working', progress });
  });

  try {
    const result = await api.run({ serial, packageIds: [...selection], dryRun });
    setScreen({ kind: 'finished', result, plan });
  } catch (error) {
    setScreen({
      kind: 'blocked',
      title: 'The run could not finish',
      body: `${error instanceof Error ? error.message : String(error)}\n\nYour restore point is safe. Press Undo on the next screen, or run the undo command, to put everything back.`,
      retry: true,
    });
  } finally {
    stop();
  }
}

async function undoLast(): Promise<void> {
  setScreen({
    kind: 'working',
    progress: { phase: 'rolling-back', done: 0, total: 1, message: 'Putting everything back…' },
  });
  try {
    const outcome = await api.undo({ serial });
    setScreen({
      kind: 'undone',
      restored: outcome.restored.length,
      failed: outcome.failed,
    });
  } catch (error) {
    setScreen({
      kind: 'blocked',
      title: 'Could not put everything back',
      body: error instanceof Error ? error.message : String(error),
      retry: true,
    });
  }
}

// ---------------------------------------------------------------- rendering

function renderBlocked(current: Extract<Screen, { kind: 'blocked' }>): Node {
  const guide = current.guide;
  const panel = el('div', {
    className: 'panel',
    children: [
      el('h2', { text: current.title }),
      el('p', { text: current.body }),
      guide
        ? el('div', {
            children: [
              el('h3', { text: guide.heading }),
              el('ol', {
                children: guide.steps.map((step) => el('li', { text: step })),
              }),
              guide.gotcha
                ? el('div', {
                    className: 'gotcha',
                    children: [
                      el('strong', { text: 'One extra step on this make of phone' }),
                      el('span', { text: guide.gotcha }),
                    ],
                  })
                : null,
            ],
          })
        : null,
    ],
  });

  const buttons = el('div', { className: 'actions' });
  if (current.retry) {
    const retry = el('button', { className: 'primary', text: 'Look again' });
    retry.addEventListener('click', () => void refreshConnection());
    buttons.append(retry);
  }

  return el('section', { className: 'centred', children: [panel, buttons] });
}

function renderChoosePhone(current: Extract<Screen, { kind: 'choose-phone' }>): Node {
  const buttons = current.phones.map((phone) => {
    const button = el('button', { text: phone.model });
    button.addEventListener('click', () => {
      serial = phone.serial;
      void (async () => {
        setScreen({ kind: 'looking' });
        try {
          const plan = await api.loadPlan(serial, showEverything);
          setScreen({
            kind: 'review',
            phone: {
              serial,
              manufacturer: plan.device.manufacturer,
              model: plan.device.model,
              androidRelease: plan.device.androidRelease,
              sdk: 0,
              oem: plan.device.oem,
            },
            plan,
            selection: initialSelection(plan),
          });
        } catch (error) {
          setScreen({
            kind: 'blocked',
            title: 'Could not read that phone',
            body: error instanceof Error ? error.message : String(error),
            retry: true,
          });
        }
      })();
    });
    return button;
  });

  return el('section', {
    className: 'centred',
    children: [
      el('div', {
        className: 'panel',
        children: [
          el('h2', { text: 'Which phone?' }),
          el('p', { text: 'More than one phone is connected. Pick the one you want to clean.' }),
          el('div', { className: 'actions', children: buttons }),
        ],
      }),
    ],
  });
}

function renderItem(
  plan: Plan,
  selection: Set<string>,
  item: Plan['items'][number],
): Node {
  const inputId = `pkg-${item.packageId.replace(/[^a-zA-Z0-9]/g, '-')}`;

  const checkbox = el('input', {
    attrs: {
      type: 'checkbox',
      id: inputId,
      ...(item.refused ? { disabled: 'disabled' } : {}),
      ...(selection.has(item.packageId) ? { checked: 'checked' } : {}),
      'aria-describedby': `${inputId}-summary`,
    },
  }) as HTMLInputElement;

  checkbox.addEventListener('change', () => {
    if (screen.kind !== 'review') return;
    setScreen({
      ...screen,
      selection: toggle(plan, screen.selection, item.packageId),
    });
  });

  const notes: Node[] = [];
  for (const refusal of item.verdict.refusals) {
    notes.push(
      el('p', { className: 'note is-blocked', text: `Cannot be removed: ${refusal.message}` }),
    );
  }
  if (item.verdict.entry?.consequence && !item.refused) {
    notes.push(
      el('p', { className: 'note', text: `If you remove it: ${item.verdict.entry.consequence}` }),
    );
  }
  for (const warning of item.verdict.warnings) {
    if (warning.code === 'restore-needs-store' || warning.code === 'breaks-other-app') {
      notes.push(el('p', { className: 'note', text: warning.message }));
    }
  }

  return el('div', {
    className: item.refused ? 'item is-blocked' : 'item',
    children: [
      checkbox,
      el('div', {
        className: 'body',
        children: [
          el('label', { attrs: { for: inputId }, text: item.label }),
          el('p', {
            className: 'summary-line',
            attrs: { id: `${inputId}-summary` },
            text: item.summary,
          }),
          ...notes,
        ],
      }),
      el('span', {
        className: item.refused ? 'tag' : `tag ${item.tier}`,
        text: item.refused ? 'blocked' : item.tier,
      }),
    ],
  });
}

function renderReview(current: Extract<Screen, { kind: 'review' }>): Node {
  const { plan, selection, phone } = current;
  const fragment = document.createDocumentFragment();

  fragment.append(
    el('div', {
      className: 'summary',
      children: [
        el('h2', {
          text:
            plan.counts.total === 0
              ? 'Nothing we recognise on this phone'
              : `${plan.counts.total} things we can tell you about`,
        }),
        el('p', {
          className: 'muted',
          text:
            plan.counts.total === 0
              ? `We have no catalogue entries for ${phone.manufacturer} yet. You can still show everything on the phone, but we cannot describe what any of it does.`
              : `${plan.counts.selectedByDefault} are ticked for you: adverts and tracking only. Anything you might actually use is left for you to decide.`,
        }),
      ],
    }),
  );

  for (const group of plan.groups) {
    const state = groupTickState(plan, selection, group.category);
    const groupBox = el('input', {
      attrs: {
        type: 'checkbox',
        'aria-label': `Select all in ${group.heading}`,
        ...(state === 'all' ? { checked: 'checked' } : {}),
      },
    }) as HTMLInputElement;
    groupBox.indeterminate = state === 'some';
    groupBox.addEventListener('change', () => {
      if (screen.kind !== 'review') return;
      setScreen({ ...screen, selection: toggleGroup(plan, screen.selection, group.category) });
    });

    fragment.append(
      el('section', {
        className: 'group',
        children: [
          el('div', {
            className: 'group-head',
            children: [
              groupBox,
              el('div', {
                children: [
                  el('h3', { text: group.heading }),
                  el('p', { className: 'muted', text: group.blurb }),
                ],
              }),
            ],
          }),
          ...orderedGroupItems(group.items).map((item) => renderItem(plan, selection, item)),
        ],
      }),
    );
  }

  const action = actionButton(selection);
  const removeButton = el('button', {
    className: 'primary',
    text: action.label,
    attrs: action.enabled ? {} : { disabled: 'disabled' },
  });
  removeButton.addEventListener('click', () => {
    const warnings = confirmWarnings(plan, selection);
    if (warnings.length > 0) {
      const proceed = window.confirm(
        [
          'Before we start, these are the things you would lose:',
          '',
          ...warnings.map((warning) => `• ${warning}`),
          '',
          'A restore point is saved first, so you can undo all of this.',
          '',
          'Go ahead?',
        ].join('\n'),
      );
      if (!proceed) return;
    }
    void startRun(plan, selection, false);
  });

  const rehearse = el('button', { text: 'Rehearse without changing anything' });
  rehearse.addEventListener('click', () => void startRun(plan, selection, true));

  const toggleAll = el('button', {
    text: showEverything ? 'Hide things we cannot describe' : 'Show everything on the phone',
  });
  toggleAll.addEventListener('click', () => {
    showEverything = !showEverything;
    void refreshConnection();
  });

  fragment.append(
    el('div', {
      className: 'actions',
      children: [removeButton, rehearse, toggleAll],
    }),
  );

  const wrapper = el('section');
  wrapper.append(fragment);
  return wrapper;
}

function renderWorking(current: Extract<Screen, { kind: 'working' }>): Node {
  const fill = el('div', { className: 'fill' });
  fill.style.width = `${Math.round(progressFraction(current.progress) * 100)}%`;

  return el('section', {
    className: 'centred',
    children: [
      el('p', { className: 'lead', text: current.progress.message }),
      el('div', {
        className: 'track',
        attrs: {
          role: 'progressbar',
          'aria-valuemin': '0',
          'aria-valuemax': String(current.progress.total),
          'aria-valuenow': String(current.progress.done),
        },
        children: [fill],
      }),
      el('p', {
        className: 'muted',
        text: 'Leave the phone plugged in. If anything goes wrong we put it all back automatically.',
      }),
    ],
  });
}

/**
 * The button that turns a bad outcome into a bug report.
 *
 * Without it, someone whose phone misbehaves uninstalls the app and says
 * nothing, and we never find out. The report is already written and already on
 * the clipboard by the time the issue page opens.
 */
function reportProblemButton(runId: string): HTMLButtonElement {
  const button = el('button', { text: 'Something went wrong' });
  button.addEventListener('click', () => {
    void (async () => {
      button.disabled = true;
      button.textContent = 'Preparing a report…';
      try {
        const report = await api.reportProblem(runId);
        button.textContent = report.copied ? 'Copied — opening GitHub' : 'Opening GitHub';
        window.open(report.url, '_blank');
        if (!report.copied) {
          // Never lose the report because the clipboard refused.
          window.prompt('Copy this report into the issue:', report.markdown);
        }
      } catch {
        button.textContent = 'Could not prepare a report';
      } finally {
        window.setTimeout(() => {
          button.disabled = false;
          button.textContent = 'Something went wrong';
        }, 4000);
      }
    })();
  });
  return button;
}

function renderFinished(current: Extract<Screen, { kind: 'finished' }>): Node {
  const described = describeResult(current.result, current.plan);
  const mark = described.tone === 'good' ? '✓' : described.tone === 'mixed' ? '!' : '↩';

  const undoButton = el('button', { text: 'Undo everything' });
  undoButton.addEventListener('click', () => void undoLast());

  const againButton = el('button', { className: 'primary', text: 'Look at the phone again' });
  againButton.addEventListener('click', () => void refreshConnection());

  const buttons: Node[] = [againButton];
  if (!current.result.dryRun && current.result.status !== 'rolled-back') {
    buttons.push(undoButton);
  }
  buttons.push(reportProblemButton(current.result.runId));

  return el('section', {
    className: 'centred',
    children: [
      el('div', { className: `verdict ${described.tone}`, text: mark }),
      el('p', { className: 'lead', text: described.headline }),
      el('ul', {
        className: 'detail',
        children: described.detail.map((line) => el('li', { text: line })),
      }),
      el('div', { className: 'actions', children: buttons }),
    ],
  });
}

function renderUndone(current: Extract<Screen, { kind: 'undone' }>): Node {
  const again = el('button', { className: 'primary', text: 'Look at the phone again' });
  again.addEventListener('click', () => void refreshConnection());

  const detail: Node[] = [
    el('li', {
      text:
        current.restored === 0
          ? 'There was nothing left to put back.'
          : `${current.restored} item${current.restored === 1 ? '' : 's'} put back on the phone.`,
    }),
  ];
  if (current.failed.length > 0) {
    detail.push(
      el('li', {
        text: `${current.failed.length} could not be put back automatically. You can reinstall them from the Play Store.`,
      }),
    );
  }

  return el('section', {
    className: 'centred',
    children: [
      el('div', { className: 'verdict good', text: '↩' }),
      el('p', { className: 'lead', text: 'Put back' }),
      el('ul', { className: 'detail', children: detail }),
      el('div', { className: 'actions', children: [again] }),
    ],
  });
}

function render(): void {
  screenRoot.replaceChildren();

  switch (screen.kind) {
    case 'looking':
      phoneLabel.textContent = '';
      screenRoot.append(
        el('section', {
          className: 'centred',
          children: [
            el('div', { className: 'spinner', attrs: { role: 'status', 'aria-label': 'Working' } }),
            el('p', { className: 'lead', text: 'Looking for your phone…' }),
          ],
        }),
      );
      break;
    case 'blocked':
      phoneLabel.textContent = '';
      screenRoot.append(renderBlocked(screen));
      break;
    case 'choose-phone':
      screenRoot.append(renderChoosePhone(screen));
      break;
    case 'reading':
      phoneLabel.textContent = `${screen.phone.manufacturer} ${screen.phone.model} · Android ${screen.phone.androidRelease}`;
      screenRoot.append(
        el('section', {
          className: 'centred',
          children: [
            el('div', { className: 'spinner', attrs: { role: 'status', 'aria-label': 'Reading' } }),
            el('p', { className: 'lead', text: 'Reading what is on the phone…' }),
            el('p', { className: 'muted', text: 'This takes a few seconds.' }),
          ],
        }),
      );
      break;
    case 'review':
      phoneLabel.textContent = `${screen.phone.manufacturer} ${screen.phone.model} · Android ${screen.phone.androidRelease}`;
      footerNote.textContent =
        'Nothing is removed until you press the button. Everything can be undone.';
      screenRoot.append(renderReview(screen));
      break;
    case 'working':
      footerNote.textContent = 'Do not unplug the phone.';
      screenRoot.append(renderWorking(screen));
      break;
    case 'finished':
      footerNote.textContent = 'You can undo this at any time, even after restarting.';
      screenRoot.append(renderFinished(screen));
      break;
    case 'undone':
      footerNote.textContent = 'Your phone is back to how it was.';
      screenRoot.append(renderUndone(screen));
      break;
  }
}

// Only used so the guide is bundled even if no problem screen is reached first.
void guideFor;

void (async () => {
  try {
    versionLabel.textContent = `v${await api.appVersion()}`;
  } catch {
    // The version is decoration; its absence must not stop the app.
  }
  await refreshConnection();
})();
