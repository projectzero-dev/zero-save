'use strict';

const storageKey = 'zero-save.goals.v1';
const yenFormatter = new Intl.NumberFormat('ja-JP');
const percentFormatter = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const dateFormatter = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'medium' });
const byId = (id) => document.getElementById(id);
const yen = (amount) => `${yenFormatter.format(amount)}円`;
const editor = byId('editor');
const form = byId('goal-form');
const goalName = byId('goal-name');
const amount = byId('amount');
const deadline = byId('deadline');
const feedback = byId('feedback');
const addButton = byId('add');
const template = byId('goal-template');
const historyTemplate = byId('history-template');
const formError = byId('form-error');

const modes = {
  add: { title: '目標を追加', button: '追加する', message: '目標を追加しました。' },
  edit: { title: '目標を編集', button: '変更を保存', message: '目標を更新しました。' },
  deposit: { title: '積立を追加', button: '積み立てる', message: '積立を追加しました。' },
  delete: { title: '目標を削除', button: '削除する', message: '目標を削除しました。' },
  correct: { title: '積立金額を訂正', button: '変更を保存', message: '積立金額を訂正しました。' },
  'remove-deposit': { title: '積立を削除', button: '削除する', message: '積立を削除しました。' },
};

let goals = [];
let storageReadFailed = false;
let activeMode;
let activeIndex;
let activeDepositIndex;
let opener;

const sumDeposits = (deposits) => deposits.reduce((total, entry) => total + entry.amount, 0);
const dayMs = 86_400_000;

function normalizeAmount(text) {
  return text.replace(/[０-９，]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
}

function parseAmount(text) {
  const normalized = normalizeAmount(text).trim();
  if (!/^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)$/.test(normalized)) return NaN;
  return Number(normalized.replaceAll(',', ''));
}

function updateDeadlines() {
  const now = new Date();
  // Compare calendar dates using UTC day numbers so daylight-saving changes cannot affect the count.
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  for (const date of byId('goals').querySelectorAll('.deadline-date[datetime]')) {
    const days = (Date.parse(date.dateTime + 'T00:00:00Z') - today) / dayMs;
    const status = date.nextElementSibling;
    status.textContent = days < 0 ? '期限超過' : days === 0 ? '本日が期限（残り0日）' : `残り${yenFormatter.format(days)}日`;
    status.classList.toggle('overdue', days < 0);
  }
}

function refreshAtMidnight() {
  const nextMidnight = new Date();
  nextMidnight.setHours(24, 0, 0, 0);
  setTimeout(() => {
    updateDeadlines();
    refreshAtMidnight();
  }, nextMidnight - Date.now() + 50);
}

try {
  const stored = localStorage.getItem(storageKey);
  if (stored !== null) {
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed) || !parsed.every((goal) =>
      goal && typeof goal.name === 'string' && goal.name.trim() &&
      Number.isSafeInteger(goal.target) && goal.target > 0 &&
      Number.isSafeInteger(goal.saved) && goal.saved >= 0
    )) {
      throw new Error('Invalid saved goals');
    }
    goals = parsed.map((goal) => {
      if (!Object.hasOwn(goal, 'deposits')) {
        // The old format stored only a balance, so its date and individual deposits are unknown.
        return { ...goal, deposits: goal.saved ? [{ amount: goal.saved, date: null }] : [] };
      }
      if (!Array.isArray(goal.deposits) || !goal.deposits.every((entry) =>
        entry && Number.isSafeInteger(entry.amount) && entry.amount > 0 &&
        (entry.date === null || (typeof entry.date === 'string' && Number.isFinite(Date.parse(entry.date))))
      ) || sumDeposits(goal.deposits) !== goal.saved) {
        throw new Error('Invalid deposit history');
      }
      return goal;
    });
  }
} catch {
  storageReadFailed = true;
  feedback.textContent = '保存データを読み込めませんでした。この画面での変更は保存されません。';
}

function render(openHistory = []) {
  byId('total').textContent = yen(goals.reduce((total, goal) => total + BigInt(goal.saved), 0n));
  byId('empty').hidden = goals.length > 0;
  const cards = goals.map((goal, index) => {
    const card = template.content.firstElementChild.cloneNode(true);
    const rate = goal.saved / goal.target * 100;
    card.querySelector('h3').textContent = goal.name;
    card.querySelector('.saved').textContent = yen(goal.saved);
    card.querySelector('.target').textContent = yen(goal.target);
    card.querySelector('.remaining').textContent = yen(Math.max(0, goal.target - goal.saved));
    if (goal.deadline) {
      card.querySelector('.deadline-info').hidden = false;
      const date = card.querySelector('.deadline-date');
      date.dateTime = goal.deadline;
      date.textContent = goal.deadline.replaceAll('-', '/');
    }
    card.querySelector('strong').textContent = rate > 0 && rate < 0.05
      ? '0.1%未満'
      : `${percentFormatter.format(goal.saved < goal.target ? Math.min(rate, 99.9) : rate)}%`;
    card.querySelector('progress').value = Math.min(rate, 100);
    for (const mode of ['deposit', 'edit', 'delete']) {
      const button = card.querySelector(`.${mode}`);
      button.addEventListener('click', () => openEditor(mode, index, button));
    }
    card.querySelector('.history').open = openHistory[index] ?? false;
    card.querySelector('.history-count').textContent = `${goal.deposits.length}件`;
    card.querySelector('.history-empty').hidden = goal.deposits.length > 0;
    const history = card.querySelector('.history-list');
    for (let entryIndex = goal.deposits.length - 1; entryIndex >= 0; entryIndex--) {
      const entry = goal.deposits[entryIndex];
      const row = historyTemplate.content.firstElementChild.cloneNode(true);
      const date = entry.date === null ? '日時不明（以前の積立分）' : dateFormatter.format(new Date(entry.date));
      row.querySelector('.history-date').textContent = date;
      row.querySelector('.history-amount').textContent = yen(entry.amount);
      for (const mode of ['correct', 'remove-deposit']) {
        const button = row.querySelector(`.${mode}`);
        button.setAttribute('aria-label', `${date}、${yen(entry.amount)}の積立を${button.textContent}`);
        button.addEventListener('click', () => openEditor(mode, index, button, entryIndex));
      }
      history.append(row);
    }
    return card;
  });
  byId('goals').replaceChildren(...cards);
  updateDeadlines();
}

function openEditor(mode, index, button, depositIndex) {
  activeMode = mode;
  activeIndex = index;
  activeDepositIndex = depositIndex;
  opener = button;
  const goal = goals[index];
  const entry = goal?.deposits[depositIndex];
  const showName = mode === 'add' || mode === 'edit';
  const deleting = mode === 'delete' || mode === 'remove-deposit';

  form.reset();
  formError.hidden = true;
  byId('dialog-title').textContent = modes[mode].title;
  byId('submit').textContent = modes[mode].button;
  byId('name-field').hidden = !showName;
  goalName.disabled = !showName;
  goalName.required = showName;
  goalName.value = showName && goal ? goal.name : '';
  byId('deadline-field').hidden = !showName;
  deadline.disabled = !showName;
  deadline.value = showName ? goal?.deadline ?? '' : '';
  byId('amount-field').hidden = deleting;
  amount.disabled = deleting;
  amount.required = !deleting;
  amount.value = mode === 'edit' ? goal.target : mode === 'correct' ? entry.amount : '';
  byId('amount-label').textContent = showName ? '目標金額（円）' : '積立金額（円）';
  const deleteMessage = byId('delete-message');
  deleteMessage.hidden = !deleting;
  if (mode === 'delete') {
    deleteMessage.textContent = `「${goal.name}」を削除すると、この目標の積立 ${yen(goal.saved)} も積立総額から除かれます。`;
  } else if (mode === 'remove-deposit') {
    deleteMessage.textContent = `「${goal.name}」の積立 ${yen(entry.amount)} を削除しますか？`;
  }
  editor.showModal();
  if (showName) goalName.focus();
  if (mode === 'deposit' || mode === 'correct') amount.focus();
}

function normalizeAmountInput(event) {
  if (event.isComposing) return;
  const normalized = normalizeAmount(amount.value);
  if (normalized === amount.value) return;
  const { selectionStart, selectionEnd, selectionDirection } = amount;
  amount.value = normalized;
  amount.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
}

amount.addEventListener('input', normalizeAmountInput);
amount.addEventListener('compositionend', normalizeAmountInput);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  formError.hidden = true;
  const nextGoals = [...goals];
  const goal = nextGoals[activeIndex];
  const value = parseAmount(amount.value);
  const name = goalName.value.trim();

  if (!amount.disabled && (!Number.isSafeInteger(value) || value < 1)) {
    formError.textContent = '金額は1〜9,007,199,254,740,991円の整数で入力してください。カンマを使う場合は3桁ずつ区切ってください。';
    formError.hidden = false;
    amount.focus();
    return;
  }
  if ((activeMode === 'add' || activeMode === 'edit') && !name) {
    formError.textContent = '目標名を入力してください。';
    formError.hidden = false;
    goalName.focus();
    return;
  }
  if (!deadline.disabled && deadline.value && !/^\d{4}-\d{2}-\d{2}$/.test(deadline.value)) {
    formError.textContent = '達成期限は西暦4桁の日付を入力してください。';
    formError.hidden = false;
    deadline.focus();
    return;
  }

  switch (activeMode) {
    case 'add':
      nextGoals.push({ name, target: value, saved: 0, deposits: [], deadline: deadline.value });
      break;
    case 'edit':
      nextGoals[activeIndex] = { ...goal, name, target: value, deadline: deadline.value };
      break;
    case 'deposit':
    case 'correct':
    case 'remove-deposit': {
      const deposits = [...goal.deposits];
      if (activeMode === 'deposit') {
        deposits.push({ amount: value, date: new Date().toISOString() });
      } else if (activeMode === 'correct') {
        deposits[activeDepositIndex] = { ...deposits[activeDepositIndex], amount: value };
      } else {
        deposits.splice(activeDepositIndex, 1);
      }
      const saved = sumDeposits(deposits);
      if (!Number.isSafeInteger(saved)) {
        formError.textContent = '現在の貯金額と積立金額の合計が上限を超えています。';
        formError.hidden = false;
        amount.focus();
        return;
      }
      nextGoals[activeIndex] = { ...goal, saved, deposits };
      break;
    }
    case 'delete':
      nextGoals.splice(activeIndex, 1);
      break;
  }

  let message = modes[activeMode].message;
  try {
    if (storageReadFailed) throw new Error('Storage unavailable');
    localStorage.setItem(storageKey, JSON.stringify(nextGoals));
  } catch {
    message += ' この画面での変更を保存できませんでした。';
  }
  const openHistory = Array.from(byId('goals').children, (card) => card.querySelector('.history').open);
  if (activeMode === 'delete') openHistory.splice(activeIndex, 1);
  if (activeMode === 'deposit') openHistory[activeIndex] = true;
  goals = nextGoals;
  editor.close();
  render(openHistory);
  feedback.textContent = message;
  const updatedCard = byId('goals').children[activeIndex];
  let focusTarget = updatedCard?.querySelector(`.${activeMode}`);
  if (activeMode === 'correct') {
    const rows = updatedCard.querySelector('.history-list').children;
    focusTarget = rows[rows.length - 1 - activeDepositIndex].querySelector('.correct');
  } else if (activeMode === 'remove-deposit') {
    focusTarget = updatedCard.querySelector('summary');
  }
  (focusTarget ?? addButton).focus();
});

addButton.addEventListener('click', () => openEditor('add', undefined, addButton));
byId('cancel').addEventListener('click', () => editor.close());
editor.addEventListener('close', () => {
  if (opener?.isConnected) opener.focus();
});

render();
refreshAtMidnight();
window.addEventListener('focus', updateDeadlines);
