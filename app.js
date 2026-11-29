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
const autoEnabled = byId('auto-enabled');
const autoAmount = byId('auto-amount');
const autoDay = byId('auto-day');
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
let storedSnapshot = null;
let activeMode;
let activeIndex;
let activeDepositIndex;
let opener;

const sumDeposits = (deposits) => deposits.reduce((total, entry) => total + entry.amount, 0);
const dayMs = 86_400_000;
const displayDate = (date) => date.replaceAll('-', '/');
const datePart = (number) => String(number).padStart(2, '0');
const monthOf = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const lastSupportedMonth = 9999 * 12 + 11;
const validAmount = (value) => Number.isSafeInteger(value) && value > 0;

function localDate(now = new Date()) {
  return `${String(now.getFullYear()).padStart(4, '0')}-${datePart(now.getMonth() + 1)}-${datePart(now.getDate())}`;
}

function scheduledDate(month, day) {
  const year = Math.floor(month / 12);
  const monthIndex = month % 12;
  const calendarYear = year < 100 ? year + 400 : year;
  const end = new Date(Date.UTC(calendarYear, monthIndex + 1, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${datePart(monthIndex + 1)}-${datePart(Math.min(day, end))}`;
}

function firstScheduleMonth(schedule, earliest) {
  const from = schedule.startDate > earliest ? schedule.startDate : earliest;
  const month = Math.max(monthOf(from), (schedule.lastMonth ?? -1) + 1);
  return scheduledDate(month, schedule.day) < from ? month + 1 : month;
}

function stopIfReached(goal) {
  return goal.saved >= goal.target && goal.auto?.enabled
    ? { ...goal, auto: { ...goal.auto, enabled: false } }
    : goal;
}

function recordDueDeposits(goal, today) {
  goal = stopIfReached(goal);
  const schedule = goal.auto;
  if (!schedule?.enabled) return goal;

  let month = firstScheduleMonth(schedule, schedule.startDate);
  const currentMonth = monthOf(today);
  if (month > currentMonth) return goal;
  let date = scheduledDate(month, schedule.day);
  if (date > today) return goal;

  const deposits = [...goal.deposits];
  let saved = goal.saved;
  let lastMonth = schedule.lastMonth;
  while (month <= currentMonth && date <= today && saved < goal.target) {
    const amount = Math.min(schedule.amount, goal.target - saved);
    deposits.push({ amount, date, automatic: true });
    saved += amount;
    lastMonth = month;
    date = scheduledDate(++month, schedule.day);
  }
  return stopIfReached({ ...goal, saved, deposits, auto: { ...schedule, lastMonth } });
}

function updatePlans() {
  const today = localDate();
  Array.from(byId('goals').children).forEach((card, index) => {
    const goal = goals[index];
    const schedule = goal.auto;
    const remaining = Math.max(0, goal.target - goal.saved);
    const status = card.querySelector('.auto-status');
    const count = card.querySelector('.plan-count');
    const date = card.querySelector('.plan-date');
    const monthly = card.querySelector('.plan-monthly');
    status.textContent = schedule?.enabled
      ? `ON・毎月${schedule.day}日（${yen(schedule.amount)}）`
      : remaining === 0 ? '目標達成済み・自動積立停止中' : 'OFF・編集から設定できます';
    count.textContent = remaining === 0 ? '0回' : '自動積立を設定してください';
    date.textContent = remaining === 0 ? '達成済み' : '自動積立を設定してください';
    monthly.textContent = remaining === 0 ? '0円' : '達成期限を設定してください';
    if (remaining === 0) return;

    if (goal.deadline && goal.deadline < today) monthly.textContent = '期限超過のため算出できません';
    else if (goal.deadline) monthly.textContent = '自動積立を設定してください';
    if (!schedule?.enabled) return;

    const firstMonth = firstScheduleMonth(schedule, today);
    const needed = Math.ceil(remaining / schedule.amount);
    const finalMonth = firstMonth + needed - 1;
    count.textContent = `${yenFormatter.format(needed)}回`;
    date.textContent = finalMonth <= lastSupportedMonth
      ? displayDate(scheduledDate(finalMonth, schedule.day))
      : '表示できる日付の範囲外です';
    if (!goal.deadline || goal.deadline < today) return;

    const deadlineMonth = monthOf(goal.deadline);
    const lastMonth = deadlineMonth - Number(scheduledDate(deadlineMonth, schedule.day) > goal.deadline);
    const slots = lastMonth - firstMonth + 1;
    monthly.textContent = slots > 0 ? yen(Math.ceil(remaining / slots)) : '期限内に積立予定日がありません';
  });
}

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
    updatePlans();
    refreshAtMidnight();
  }, nextMidnight - Date.now() + 50);
}

function saveGoals(nextGoals) {
  if (storageReadFailed || localStorage.getItem(storageKey) !== storedSnapshot) return false;
  const serialized = JSON.stringify(nextGoals);
  localStorage.setItem(storageKey, serialized);
  storedSnapshot = serialized;
  return true;
}

try {
  const stored = localStorage.getItem(storageKey);
  storedSnapshot = stored;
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
      date.textContent = displayDate(goal.deadline);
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
      const date = entry.automatic ? displayDate(entry.date)
        : entry.date === null ? '日時不明（以前の積立分）' : dateFormatter.format(new Date(entry.date));
      row.querySelector('.history-date').textContent = date;
      row.querySelector('.history-source').hidden = !entry.automatic;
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
  updatePlans();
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
  byId('auto-field').hidden = !showName;
  autoEnabled.disabled = !showName;
  autoEnabled.checked = showName && Boolean(goal?.auto?.enabled);
  autoAmount.value = showName ? goal?.auto?.amount ?? '' : '';
  autoDay.value = showName ? goal?.auto?.day ?? 1 : 1;
  updateAutoFields();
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
  const input = event.currentTarget;
  const normalized = normalizeAmount(input.value);
  if (normalized === input.value) return;
  const { selectionStart, selectionEnd, selectionDirection } = input;
  input.value = normalized;
  input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
}

function updateAutoFields() {
  const show = !autoEnabled.disabled && autoEnabled.checked;
  byId('auto-settings').hidden = !show;
  autoAmount.disabled = !show;
  autoDay.disabled = !show;
}

function scheduleFromForm(previous, today) {
  if (!autoEnabled.checked) return previous && { ...previous, enabled: false };
  const amount = parseAmount(autoAmount.value);
  const day = Number(autoDay.value);
  if (previous?.enabled && previous.amount === amount && previous.day === day) return previous;
  return { enabled: true, amount, day, startDate: today, lastMonth: previous?.lastMonth ?? null };
}

for (const input of [amount, autoAmount]) {
  input.addEventListener('input', normalizeAmountInput);
  input.addEventListener('compositionend', normalizeAmountInput);
}
for (let day = 1; day <= 31; day++) autoDay.add(new Option(`${day}日`, day));
autoEnabled.addEventListener('change', updateAutoFields);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  formError.hidden = true;
  const nextGoals = [...goals];
  const goal = nextGoals[activeIndex];
  const value = parseAmount(amount.value);
  const name = goalName.value.trim();
  const today = localDate();

  if (!amount.disabled && !validAmount(value)) {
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
  if (!autoAmount.disabled && !validAmount(parseAmount(autoAmount.value))) {
    formError.textContent = '毎月の積立金額は1〜9,007,199,254,740,991円の整数で入力してください。カンマを使う場合は3桁ずつ区切ってください。';
    formError.hidden = false;
    autoAmount.focus();
    return;
  }
  if (!autoDay.disabled && !autoDay.value) {
    formError.textContent = '毎月の積立日を選択してください。';
    formError.hidden = false;
    autoDay.focus();
    return;
  }

  switch (activeMode) {
    case 'add':
      nextGoals.push(recordDueDeposits({
        name, target: value, saved: 0, deposits: [], deadline: deadline.value,
        auto: scheduleFromForm(undefined, today),
      }, today));
      break;
    case 'edit':
      nextGoals[activeIndex] = recordDueDeposits({
        ...goal, name, target: value, deadline: deadline.value, auto: scheduleFromForm(goal.auto, today),
      }, today);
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
      nextGoals[activeIndex] = stopIfReached({ ...goal, saved, deposits });
      break;
    }
    case 'delete':
      nextGoals.splice(activeIndex, 1);
      break;
  }

  try {
    if (!saveGoals(nextGoals)) {
      formError.textContent = storageReadFailed
        ? '保存データを読み込めなかったため、変更を保存できません。'
        : '別の画面でデータが更新されました。ページを再読み込みしてください。';
      formError.hidden = false;
      return;
    }
  } catch {
    formError.textContent = '変更を保存できませんでした。もう一度お試しください。';
    formError.hidden = false;
    return;
  }
  const openHistory = Array.from(byId('goals').children, (card) => card.querySelector('.history').open);
  if (activeMode === 'delete') openHistory.splice(activeIndex, 1);
  if (activeMode === 'deposit') openHistory[activeIndex] = true;
  goals = nextGoals;
  editor.close();
  render(openHistory);
  feedback.textContent = modes[activeMode].message;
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

function processStartupDeposits() {
  const today = localDate();
  const nextGoals = goals.map((goal) => recordDueDeposits(goal, today));
  if (nextGoals.every((goal, index) => goal === goals[index])) return;
  try {
    if (!saveGoals(nextGoals)) throw new Error('Could not save automatic deposits');
    const added = nextGoals.reduce((count, goal, index) => count + goal.deposits.length - goals[index].deposits.length, 0);
    goals = nextGoals;
    if (added > 0) feedback.textContent = `自動積立を${yenFormatter.format(added)}件記録しました。`;
  } catch {
    feedback.textContent = '自動積立を保存できませんでした。ページを再読み込みしてください。';
  }
}

processStartupDeposits();
render();
refreshAtMidnight();
window.addEventListener('focus', () => {
  updateDeadlines();
  updatePlans();
});
