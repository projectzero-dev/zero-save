'use strict';

const storageKey = 'zero-save.goals.v1';
const yenFormatter = new Intl.NumberFormat('ja-JP');
const percentFormatter = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const byId = (id) => document.getElementById(id);
const yen = (amount) => `${yenFormatter.format(amount)}円`;
const editor = byId('editor');
const form = byId('goal-form');
const goalName = byId('goal-name');
const amount = byId('amount');
const feedback = byId('feedback');
const addButton = byId('add');
const template = byId('goal-template');
const formError = byId('form-error');

const modes = {
  add: { title: '目標を追加', button: '追加する', message: '目標を追加しました。' },
  edit: { title: '目標を編集', button: '変更を保存', message: '目標を更新しました。' },
  deposit: { title: '積立を追加', button: '積み立てる', message: '積立を追加しました。' },
  delete: { title: '目標を削除', button: '削除する', message: '目標を削除しました。' },
};

let goals = [];
let storageReadFailed = false;
let activeMode;
let activeIndex;
let opener;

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
    goals = parsed;
  }
} catch {
  storageReadFailed = true;
  feedback.textContent = '保存データを読み込めませんでした。この画面での変更は保存されません。';
}

function render() {
  byId('total').textContent = yen(goals.reduce((total, goal) => total + BigInt(goal.saved), 0n));
  byId('empty').hidden = goals.length > 0;
  const cards = goals.map((goal, index) => {
    const card = template.content.firstElementChild.cloneNode(true);
    const rate = goal.saved / goal.target * 100;
    card.querySelector('h3').textContent = goal.name;
    card.querySelector('.saved').textContent = yen(goal.saved);
    card.querySelector('.target').textContent = yen(goal.target);
    card.querySelector('strong').textContent = rate > 0 && rate < 0.05
      ? '0.1%未満'
      : `${percentFormatter.format(goal.saved < goal.target ? Math.min(rate, 99.9) : rate)}%`;
    card.querySelector('progress').value = Math.min(rate, 100);
    for (const mode of ['deposit', 'edit', 'delete']) {
      const button = card.querySelector(`.${mode}`);
      button.addEventListener('click', () => openEditor(mode, index, button));
    }
    return card;
  });
  byId('goals').replaceChildren(...cards);
}

function openEditor(mode, index, button) {
  activeMode = mode;
  activeIndex = index;
  opener = button;
  const goal = goals[index];
  const showName = mode === 'add' || mode === 'edit';
  const deleting = mode === 'delete';

  form.reset();
  formError.hidden = true;
  byId('dialog-title').textContent = modes[mode].title;
  byId('submit').textContent = modes[mode].button;
  byId('name-field').hidden = !showName;
  goalName.disabled = !showName;
  goalName.required = showName;
  goalName.value = showName && goal ? goal.name : '';
  byId('amount-field').hidden = deleting;
  amount.disabled = deleting;
  amount.required = !deleting;
  amount.value = mode === 'edit' ? goal.target : '';
  byId('amount-label').textContent = mode === 'deposit' ? '積立金額（円）' : '目標金額（円）';
  const deleteMessage = byId('delete-message');
  deleteMessage.hidden = !deleting;
  deleteMessage.textContent = deleting
    ? `「${goal.name}」を削除すると、この目標の積立 ${yen(goal.saved)} も積立総額から除かれます。`
    : '';
  editor.showModal();
  if (showName) goalName.focus();
  if (mode === 'deposit') amount.focus();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  formError.hidden = true;
  const nextGoals = [...goals];
  const goal = nextGoals[activeIndex];
  const value = amount.valueAsNumber;
  const name = goalName.value.trim();

  if (activeMode !== 'delete' && (!Number.isSafeInteger(value) || value < 1)) {
    formError.textContent = '金額は1円以上の整数で入力してください。';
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

  switch (activeMode) {
    case 'add':
      nextGoals.push({ name, target: value, saved: 0 });
      break;
    case 'edit':
      nextGoals[activeIndex] = { ...goal, name, target: value };
      break;
    case 'deposit': {
      const saved = goal.saved + value;
      if (!Number.isSafeInteger(saved)) {
        formError.textContent = '現在の貯金額と積立金額の合計が上限を超えています。';
        formError.hidden = false;
        amount.focus();
        return;
      }
      nextGoals[activeIndex] = { ...goal, saved };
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
  goals = nextGoals;
  editor.close();
  render();
  feedback.textContent = message;
  const updatedCard = byId('goals').children[activeIndex];
  (updatedCard?.querySelector(`.${activeMode}`) ?? addButton).focus();
});

addButton.addEventListener('click', () => openEditor('add', undefined, addButton));
byId('cancel').addEventListener('click', () => editor.close());
editor.addEventListener('close', () => {
  if (opener?.isConnected) opener.focus();
});

render();
