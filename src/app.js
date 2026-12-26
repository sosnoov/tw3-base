/* ============================================================
   База данных «Третий мир: Война королей»
   Один файл без импортов — минимум точек отказа.
   ============================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/* ---------- состояние ---------- */

const KEYS = ['castles', 'mine', 'candidates', 'targets', 'scouts'];

const state = { castles: [], mine: [], candidates: [], targets: [], scouts: [] };

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function toInt(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function splitList(v) {
  return String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
const arr = (v) => (Array.isArray(v) ? v.map((s) => String(s).trim()).filter(Boolean) : splitList(v));

function emptyState() {
  return { castles: [], mine: [], candidates: [], targets: [], scouts: [] };
}

// Время последнего локального изменения — по нему сравниваем с сервером.
let lastChangeAt = Date.now();

function snapshot() {
  return {
    version: 3,
    updatedAt: lastChangeAt,
    castles: state.castles,
    mine: state.mine,
    candidates: state.candidates,
    targets: state.targets,
    scouts: state.scouts,
  };
}

function serialize() {
  return JSON.stringify({ ...snapshot(), exportedAt: new Date().toISOString() }, null, 2);
}

function isEmpty() {
  return KEYS.every((k) => state[k].length === 0);
}

function normalize(kind, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const x = toInt(raw.x);
  const y = toInt(raw.y);
  if (x === null || y === null) return null;

  const base = { id: str(raw.id) || uid(), x, y };

  switch (kind) {
    case 'castles': {
      const legacy = arr(raw.tags).map((t) => t.toLowerCase());
      return {
        ...base,
        player: str(raw.player),
        comment: str(raw.comment),
        army: Boolean(raw.army) || legacy.includes('армия'),
        trash: Boolean(raw.trash) || legacy.includes('помойка'),
        potential: Boolean(raw.potential) || legacy.includes('потенциальный'),
        portal: Boolean(raw.portal),
        oases: Boolean(raw.oases),
      };
    }
    case 'mine':
      return { ...base, name: str(raw.name) || `Замок ${x}:${y}`, note: str(raw.note) };
    case 'candidates':
      return {
        ...base,
        portal: Boolean(raw.portal),
        oases: Boolean(raw.oases),
      };
    case 'targets':
      return { ...base, from: str(raw.from), army: str(raw.army), trash: Boolean(raw.trash), note: str(raw.note) };
    case 'scouts':
      return {
        ...base,
        date: str(raw.date),
        from: str(raw.from),
        dist: Number.isFinite(Number(raw.dist)) ? Number(raw.dist) : null,
        army: Boolean(raw.army),
        trash: Boolean(raw.trash),
        potential: Boolean(raw.potential),
        done: Boolean(raw.done),
      };
    default:
      return null;
  }
}

function applyState(raw) {
  for (const key of KEYS) state[key] = [];
  if (!raw || typeof raw !== 'object') return;
  for (const key of KEYS) {
    const list = Array.isArray(raw[key]) ? raw[key] : [];
    state[key] = list.map((item) => normalize(key, item)).filter(Boolean);
  }

  // Потенциальные замки живут в общем списке замков с меткой «потенциальный».
  if (state.candidates.length) {
    for (const c of state.candidates) {
      const existing = state.castles.find((k) => k.x === c.x && k.y === c.y);
      if (existing) {
        existing.potential = true;
        existing.portal = existing.portal || c.portal;
        existing.oases = existing.oases || c.oases;
      } else {
        state.castles.push({
          id: c.id,
          x: c.x,
          y: c.y,
          player: '',
          comment: '',
          army: false,
          trash: false,
          potential: true,
          portal: c.portal,
          oases: c.oases,
        });
      }
    }
    state.candidates = [];
  }
}

// Потенциальные замки — это те же записи, что и в «Замках», только с меткой.
function listFor(kind) {
  return kind === 'candidates' ? state.castles : state[kind];
}

/* ---------- хранилище ---------- */

const STORE_KEY = 'tw3-castle-db-v2';

const storageAvailable = (() => {
  try {
    localStorage.setItem('__tw3_probe__', '1');
    localStorage.removeItem('__tw3_probe__');
    return true;
  } catch (err) {
    return false;
  }
})();

// Только запись в браузер, без обращения к серверу.
function saveLocal() {
  if (!storageAvailable) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(snapshot()));
  } catch (err) {
    /* переполнение или запрет — работаем в памяти */
  }
}

function saveState() {
  lastChangeAt = Date.now();
  saveLocal();
  scheduleSync();
}

function loadState() {
  if (!storageAvailable) return null;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function clearStore() {
  if (!storageAvailable) return;
  try {
    localStorage.removeItem(STORE_KEY);
  } catch (err) {
    /* ничего */
  }
}

/* ---------- резервная копия ---------- */

const BACKUP_KEY = 'tw3-castle-db-backup';

// Копия текущего состояния перед опасной операцией (загрузка с сервера, импорт).
function backupLocal() {
  if (!storageAvailable) return;
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify(snapshot()));
  } catch (err) {
    /* нет места */
  }
}

function restoreBackup() {
  if (!storageAvailable) return false;
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    if (!raw) return false;
    applyState(JSON.parse(raw));
    saveState();
    renderAll();
    return true;
  } catch (err) {
    return false;
  }
}

function backupStatus(msg, kind) {
  const el = $('#backup-status');
  if (!el) return;
  el.textContent = msg;
  el.className = 'sync-status' + (kind ? ` ${kind}` : '');
}

function backupDownload() {
  const blob = new Blob([serialize()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `baza-zamkov_${stamp()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  backupStatus('Копия скачана', 'ok');
  toast('Копия скачана');
}

/* ---------- геометрия ---------- */

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function nearestMine(point) {
  let best = null;
  for (const castle of state.mine) {
    const d = dist(point, castle);
    if (!best || d < best.d) best = { castle, d };
  }
  return best;
}

function fmtDist(d) {
  if (d === null || d === undefined || !Number.isFinite(d)) return '—';
  return d.toFixed(1);
}

/* ---------- справочники ---------- */

const STATUS = {
  unknown: ['не разведан', 'badge-muted'],
  scouted: ['разведан', 'badge-ok'],
  empty: ['пустой', 'badge-warn'],
};

const PRIORITY = {
  high: ['высокий', 'badge-danger'],
  mid: ['средний', 'badge-warn'],
  low: ['низкий', 'badge-muted'],
};

const RESULT = {
  success: ['успех', 'badge-ok'],
  fail: ['провал', 'badge-danger'],
  empty: ['пусто', 'badge-muted'],
};

const STATUS_OPTIONS = [['unknown', 'не разведан'], ['scouted', 'разведан'], ['empty', 'пустой']];
const PRIORITY_OPTIONS = [['high', 'высокий'], ['mid', 'средний'], ['low', 'низкий']];
const RESULT_OPTIONS = [['success', 'успех'], ['fail', 'провал'], ['empty', 'пусто']];

/* ---------- схемы полей ---------- */

const SCHEMAS = {
  castles: {
    title: 'Замок',
    addLabel: 'Добавить замок',
    fields: [
      { name: 'x', label: 'X', type: 'number', width: 'narrow' },
      { name: 'y', label: 'Y', type: 'number', width: 'narrow' },
      { name: 'player', label: 'Игрок', type: 'text', width: 'normal' },
      { name: 'comment', label: 'Комментарий', type: 'text', width: 'wide' },
      { name: 'army', label: 'Армия', type: 'checkbox' },
      { name: 'trash', label: 'Помойка', type: 'checkbox' },
      { name: 'potential', label: 'Потенциальный', type: 'checkbox' },
    ],
  },
  mine: {
    title: 'Мой замок',
    addLabel: 'Добавить',
    fields: [
      { name: 'name', label: 'Название', type: 'text', width: 'wide' },
      { name: 'x', label: 'X', type: 'number', width: 'narrow' },
      { name: 'y', label: 'Y', type: 'number', width: 'narrow' },
      { name: 'note', label: 'Заметка', type: 'text', width: 'wide' },
    ],
  },
  candidates: {
    title: 'Потенциальный замок',
    addLabel: 'Добавить',
    fields: [
      { name: 'x', label: 'X', type: 'number', width: 'narrow' },
      { name: 'y', label: 'Y', type: 'number', width: 'narrow' },
      { name: 'portal', label: 'Портал 50 лвл', type: 'checkbox' },
      { name: 'oases', label: 'Оазисы рядом', type: 'checkbox' },
    ],
  },
  targets: {
    title: 'Цель разведки',
    addLabel: 'Добавить цель',
    fields: [
      { name: 'x', label: 'X', type: 'number', width: 'narrow' },
      { name: 'y', label: 'Y', type: 'number', width: 'narrow' },
      { name: 'from', label: 'Отправить из', type: 'text', width: 'normal', datalist: 'mine-names' },
      { name: 'army', label: 'Армия', type: 'text', width: 'normal' },
      { name: 'trash', label: 'Помойка', type: 'checkbox' },
      { name: 'note', label: 'Заметка', type: 'text', width: 'wide' },
    ],
  },
  scouts: {
    title: 'Запись разведки',
    addLabel: 'Записать',
    fields: [
      { name: 'date', label: 'Дата', type: 'date', width: 'normal', default: 'today' },
      { name: 'x', label: 'X', type: 'number', width: 'narrow' },
      { name: 'y', label: 'Y', type: 'number', width: 'narrow' },
      { name: 'from', label: 'Откуда (ближайший мой)', type: 'text', width: 'wide', datalist: 'mine-names' },
      { name: 'army', label: 'Есть армия', type: 'checkbox' },
      { name: 'trash', label: 'Помойка', type: 'checkbox' },
      { name: 'potential', label: 'В потенциальные', type: 'checkbox' },
    ],
  },
};

/* ---------- утилиты ---------- */

const ui = { tab: 'scout', search: '', sort: 'dist', radius: 10, radiusOn: false, collapsed: new Set() };

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2400);
}

const dash = () => '<span class="muted">—</span>';

function chips(list) {
  if (!list || !list.length) return dash();
  return list.map((t) => `<span class="chip">${esc(t)}</span>`).join(' ');
}

function badge(pair) {
  const [label, cls] = pair;
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function matches(text) {
  const q = ui.search.trim().toLowerCase();
  if (!q) return true;
  return String(text).toLowerCase().includes(q);
}

function rowClass(near) {
  if (!ui.radiusOn || !near) return '';
  return near.d <= ui.radius ? 'in-radius' : 'out-radius';
}

function rowActions(kind, id, extra = '') {
  return (
    `<div class="row-actions">${extra}` +
    `<button class="icon-btn" type="button" data-act="edit" data-kind="${kind}" data-id="${id}" title="Изменить">✎</button>` +
    `<button class="icon-btn danger" type="button" data-act="del" data-kind="${kind}" data-id="${id}" title="Удалить">✕</button>` +
    `</div>`
  );
}

function emptyRow(cols, text) {
  return `<tr class="empty"><td colspan="${cols}">${esc(text)}</td></tr>`;
}

/* ---------- генерация полей ---------- */

function defaultFor(f) {
  if (f.default === 'today') return today();
  if (f.type === 'select') return f.options[0][0];
  if (f.type === 'checkbox') return false;
  return '';
}

function fieldHtml(f, value) {
  const width = f.width ? ` ${f.width}` : '';

  if (f.type === 'select') {
    const opts = f.options
      .map(([v, label]) => `<option value="${v}"${String(value) === v ? ' selected' : ''}>${esc(label)}</option>`)
      .join('');
    return `<label class="field${width}"><span>${esc(f.label)}</span><select name="${f.name}">${opts}</select></label>`;
  }

  if (f.type === 'checkbox') {
    return `<label class="check${width}"><input type="checkbox" name="${f.name}"${value ? ' checked' : ''}> ${esc(f.label)}</label>`;
  }

  const val = Array.isArray(value) ? value.join(', ') : value ?? '';
  const list = f.datalist ? ` list="${f.datalist}"` : '';
  const isNum = f.type === 'number';
  const type = isNum ? 'text' : f.type;
  const extra = isNum ? ' inputmode="numeric" autocomplete="off" placeholder="0"' : ' autocomplete="off"';
  return `<label class="field${width}"><span>${esc(f.label)}</span><input name="${f.name}" type="${type}" value="${esc(val)}"${list}${extra}></label>`;
}

function readForm(form, fields) {
  const fd = new FormData(form);
  const out = {};
  for (const f of fields) {
    const raw = fd.get(f.name);
    if (f.type === 'checkbox') out[f.name] = raw === 'on';
    else if (f.list) out[f.name] = splitList(raw);
    else if (f.type === 'number') out[f.name] = toInt(raw);
    else out[f.name] = str(raw);
  }
  return out;
}

function showFormError(form, msg) {
  const box = form ? form.querySelector('.form-error') : null;
  if (!box) {
    toast(msg);
    return;
  }
  box.textContent = msg;
  box.hidden = false;
}

function clearFormError(form) {
  const box = form ? form.querySelector('.form-error') : null;
  if (box) box.hidden = true;
}

/* ---------- рендер: разведка ---------- */

function renderTargets() {
  let rows = state.targets.map((t) => ({ ...t, near: nearestMine(t) }));
  rows = rows.filter((r) => matches(`${r.x}:${r.y} ${r.from} ${r.army} ${r.note}`));
  sortRows(rows, 'targets');

  const tbody = $('#tbody-targets');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = emptyRow(7, state.targets.length ? 'Ничего не найдено по фильтру.' : 'Активных целей нет.');
    return;
  }

  tbody.innerHTML = rows
    .map(
      (r) => `<tr class="${rowClass(r.near)}">
      <td class="coords">${r.x}:${r.y}</td>
      <td>${r.from ? esc(r.from) : dash()}</td>
      <td>${r.army ? esc(r.army) : dash()}</td>
      <td>${r.trash ? '<span class="yes">✓</span>' : dash()}</td>
      <td>${r.note ? esc(r.note) : dash()}</td>
      <td class="num">${r.near ? fmtDist(r.near.d) : '—'}</td>
      <td class="actions">${rowActions(
        'targets',
        r.id,
        `<button class="icon-btn ok" type="button" data-act="done" data-kind="targets" data-id="${r.id}" title="Перенести в историю">✓</button>`,
      )}</td>
    </tr>`,
    )
    .join('');
}

function renderScouts() {
  const rows = state.scouts.filter((s) => matches(`${s.date} ${s.x}:${s.y} ${s.from}`));
  sortRows(rows, 'scouts');

  const tbody = $('#tbody-scouts');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = emptyRow(8, state.scouts.length ? 'Ничего не найдено по фильтру.' : 'Разведок пока нет — введите координаты выше.');
    return;
  }

  const box = (r, field) =>
    `<input type="checkbox" class="row-check" data-flag="${field}" data-id="${r.id}"${r[field] ? ' checked' : ''}>`;

  tbody.innerHTML = rows
    .map(
      (r) => `<tr class="pending">
      <td class="coords" data-label="Дата">${r.date ? esc(r.date) : dash()}</td>
      <td class="coords" data-label="Координаты">${r.x}:${r.y}</td>
      <td data-label="Откуда">${r.from ? esc(r.from) : dash()}</td>
      <td class="num" data-label="До моего">${r.dist === null || r.dist === undefined ? '—' : fmtDist(r.dist)}</td>
      <td class="center" data-label="Армия">${box(r, 'army')}</td>
      <td class="center" data-label="Помойка">${box(r, 'trash')}</td>
      <td class="center" data-label="В потенциальные">${box(r, 'potential')}</td>
      <td class="actions">${rowActions(
        'scouts',
        r.id,
        `<button class="icon-btn ok" type="button" data-act="confirm" data-kind="scouts" data-id="${r.id}" title="Подтвердить и перенести в Замки">✓</button>`,
      )}</td>
    </tr>`,
    )
    .join('');
}

/* ---------- рендер: замки ---------- */

function castleTags(r) {
  const list = [];
  if (r.army) list.push('армия');
  if (r.trash) list.push('помойка');
  if (r.potential) list.push('потенциальный');
  return list;
}

// Приоритет подсветки: синий (мой) → красный (помойка) → зелёный (потенциальный) → оранжевый (армия).
function castleRowClass(r) {
  if (r.isMine) return 'row-mine';
  if (r.trash) return 'row-trash';
  if (r.potential) return 'row-potential';
  if (r.army) return 'row-army';
  return '';
}

function renderCastles() {
  const byCoords = (a, b) => a.x - b.x || a.y - b.y;

  const others = state.castles
    .map((c) => {
      const near = nearestMine(c);
      return {
        ...c,
        kind: 'castles',
        isMine: false,
        near,
        dist: near ? near.d : Infinity,
        ownerId: near ? near.castle.id : null,
      };
    })
    .filter((r) => matches(`${r.x}:${r.y} ${r.player} ${r.comment} ${castleTags(r).join(' ')}`));

  // Каждый замок принадлежит ровно одному моему замку — ближайшему.
  const innerSort = (a, b) => {
    if (ui.sort === 'coords') return byCoords(a, b);
    if (ui.sort === 'alpha') return String(a.player).localeCompare(String(b.player), 'ru') || byCoords(a, b);
    return a.dist - b.dist || byCoords(a, b);
  };

  const groups = state.mine.map((m) => ({
    mine: m,
    rows: others.filter((r) => r.ownerId === m.id).sort(innerSort),
  }));

  const orphans = others.filter((r) => !r.ownerId).sort(innerSort);

  const tbody = $('#tbody-castles');
  if (!tbody) return;
  if (!others.length && !state.mine.length) {
    tbody.innerHTML = emptyRow(
      7,
      state.castles.length ? 'Ничего не найдено по фильтру.' : 'Замков пока нет — добавьте первый.',
    );
    return;
  }

  const tagBox = (r, flag, label) =>
    `<label class="tag-check" title="${label}"><input type="checkbox" data-tag="${flag}" data-id="${r.id}"${
      r[flag] ? ' checked' : ''
    }><span>${label}</span></label>`;

  const rowHtml = (r, i) => {
      const player = r.player ? esc(r.player) : '<span class="muted">заброшка</span>';

      const commentCell = `<input class="cell-input" type="text" data-inline="comment" data-kind="${r.kind}" data-id="${
        r.id
      }" value="${esc(r.comment)}" placeholder="—">`;

      const tagsCell = r.isMine
        ? '<span class="chip chip-mine">мой замок</span>'
        : `<div class="tag-checks">${tagBox(r, 'army', 'армия')}${tagBox(r, 'trash', 'помойка')}${tagBox(
            r,
            'potential',
            'потенц.',
          )}</div>`;

      return `<tr class="${castleRowClass(r)}">
      <td class="num" data-label="№">${i + 1}</td>
      <td class="coords" data-label="Координаты">${r.x}:${r.y}</td>
      <td data-label="Игрок">${player}</td>
      <td class="cell-edit" data-label="Комментарий">${commentCell}</td>
      <td data-label="Метки">${tagsCell}</td>
      <td class="num" data-label="До моего">${r.isMine ? '0.0' : r.near ? fmtDist(r.near.d) : '—'}</td>
      <td class="actions">${rowActions(r.kind, r.id)}</td>
    </tr>`;
  };

  let html = '';
  let counter = 0;

  const groupHead = (title, sub, mineId, count) => {
    const isCollapsed = mineId ? ui.collapsed.has(mineId) : false;
    return `<tr class="group-mine${isCollapsed ? ' is-collapsed' : ''}"${
      mineId ? ` data-group="${mineId}"` : ''
    }><td colspan="7">
      <div class="group-head">
        ${mineId ? '<span class="group-toggle" aria-hidden="true">▾</span>' : ''}
        <span class="group-title">${title}</span>
        <span class="group-sub">${sub}</span>
        <span class="group-count">${count}</span>
        ${mineId ? `<span class="group-actions">${rowActions('mine', mineId)}</span>` : ''}
      </div>
    </td></tr>`;
  };

  for (const g of groups) {
    html += groupHead(esc(g.mine.name), `${g.mine.x}:${g.mine.y}`, g.mine.id, g.rows.length);

    if (ui.collapsed.has(g.mine.id)) continue;

    if (!g.rows.length) {
      html += '<tr class="empty"><td colspan="7">Ближайших замков нет</td></tr>';
      continue;
    }

    for (const r of g.rows) {
      counter += 1;
      html += rowHtml(r, counter);
    }
  }

  if (orphans.length) {
    html += groupHead('Без своего замка', 'добавьте замок на вкладке «Мои замки»', null, orphans.length);
    for (const r of orphans) {
      counter += 1;
      html += rowHtml(r, counter);
    }
  }

  tbody.innerHTML = html;
}

/* ---------- рендер: мои замки ---------- */

function renderMine() {
  const tbody = $('#tbody-mine');
  if (!tbody) return;

  if (!state.mine.length) {
    tbody.innerHTML = emptyRow(4, 'Замков пока нет — добавьте первый.');
    return;
  }

  tbody.innerHTML = state.mine
    .map(
      (r) => `<tr>
      <td class="strong" data-label="Имя">${esc(r.name)}</td>
      <td class="coords" data-label="Координаты">${r.x}:${r.y}</td>
      <td data-label="Заметка">${r.note ? esc(r.note) : dash()}</td>
      <td class="actions">${rowActions('mine', r.id)}</td>
    </tr>`,
    )
    .join('');
}

/* ---------- рендер: потенциальные ---------- */

function candidateSigns(r) {
  const list = [];
  if (r.portal) list.push('Портал 50 лвл');
  if (r.oases) list.push('Оазисы рядом');
  return list;
}

function renderCandidates() {
  const rows = state.castles
    .filter((c) => c.potential)
    .map((c) => ({ ...c, near: nearestMine(c) }))
    .sort((a, b) => (a.near ? a.near.d : Infinity) - (b.near ? b.near.d : Infinity) || a.x - b.x || a.y - b.y);

  const tbody = $('#tbody-candidates');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = emptyRow(4, 'Потенциальных замков нет — добавьте первый.');
    return;
  }

  tbody.innerHTML = rows
    .map(
      (r) => `<tr class="${rowClass(r.near)}">
      <td class="coords" data-label="Координаты">${r.x}:${r.y}</td>
      <td data-label="Признаки">${chips(candidateSigns(r))}</td>
      <td class="num" data-label="До моего">${r.near ? fmtDist(r.near.d) : '—'}</td>
      <td class="actions">${rowActions('candidates', r.id)}</td>
    </tr>`,
    )
    .join('');
}

/* ---------- проверка захвата оазисов ---------- */

function checkLimits() {
  const lineEl = $('#check-line');
  const diagEl = $('#check-diag');
  const line = toInt(lineEl ? lineEl.value : '');
  const diag = toInt(diagEl ? diagEl.value : '');
  return {
    line: line === null ? 6 : Math.max(0, line),
    diag: diag === null ? 5 : Math.max(0, diag),
  };
}

// Правило: по одной линии — до 6 клеток, по диагонали — до 5.
function oasisRule(cx, cy, ox, oy, limits) {
  const dx = ox - cx;
  const dy = oy - cy;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  const d = Math.sqrt(dx * dx + dy * dy);
  const onLine = adx === 0 || ady === 0;
  const limit = onLine ? limits.line : limits.diag;
  return { dx, dy, adx, ady, d, onLine, limit, ok: d <= limit + 1e-9 };
}

function readCheckCenter() {
  const xEl = $('#check-x');
  const yEl = $('#check-y');
  return { x: toInt(xEl ? xEl.value : ''), y: toInt(yEl ? yEl.value : '') };
}

function readOases() {
  const list = [];
  for (let n = 1; n <= 3; n += 1) {
    const xEl = $(`#oasis-${n}-x`);
    const yEl = $(`#oasis-${n}-y`);
    list.push({ n, x: toInt(xEl ? xEl.value : ''), y: toInt(yEl ? yEl.value : '') });
  }
  return list;
}

function renderCheckMap(center, oases, limits) {
  const svg = $('#check-map');
  if (!svg) return;

  const R = 7;
  const N = R * 2 + 1;
  const cell = 26;
  const size = N * cell;

  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);

  let out = '';

  for (let j = 0; j < N; j += 1) {
    for (let i = 0; i < N; i += 1) {
      const dx = i - R;
      const dy = j - R;
      const r = oasisRule(0, 0, dx, dy, limits);
      const fill = r.ok ? 'rgba(63,185,80,0.18)' : 'rgba(255,255,255,0.02)';
      out += `<rect x="${i * cell}" y="${j * cell}" width="${cell}" height="${cell}" fill="${fill}" stroke="#1e2833" stroke-width="1"/>`;
    }
  }

  // оси
  out += `<line x1="${R * cell + cell / 2}" y1="0" x2="${R * cell + cell / 2}" y2="${size}" stroke="#2c3b4c" stroke-width="1"/>`;
  out += `<line x1="0" y1="${R * cell + cell / 2}" x2="${size}" y2="${R * cell + cell / 2}" stroke="#2c3b4c" stroke-width="1"/>`;

  // замок
  const cxPx = R * cell + cell / 2;
  const cyPx = R * cell + cell / 2;
  out += `<circle cx="${cxPx}" cy="${cyPx}" r="8" fill="#388bfd"/>`;

  // оазисы
  if (center.x !== null && center.y !== null) {
    for (const o of oases) {
      if (o.x === null || o.y === null) continue;

      const dx = o.x - center.x;
      const dy = o.y - center.y;
      if (Math.abs(dx) > R || Math.abs(dy) > R) continue;

      const r = oasisRule(center.x, center.y, o.x, o.y, limits);
      const px = (R + dx) * cell + cell / 2;
      const py = (R + dy) * cell + cell / 2;
      const color = r.ok ? '#3fb950' : '#f85149';

      out += `<circle cx="${px}" cy="${py}" r="9" fill="${color}" stroke="#0d1218" stroke-width="1.5"/>`;
      out += `<text x="${px}" y="${py + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#0d1218">${o.n}</text>`;
    }
  }

  svg.innerHTML = out;
}

function renderCheckCastles() {
  const sel = $('#check-castle');
  if (!sel) return;

  const current = sel.value;
  sel.innerHTML =
    '<option value="">— ввести вручную —</option>' +
    state.mine.map((m) => `<option value="${m.id}">${esc(m.name)} (${m.x}:${m.y})</option>`).join('');

  if (current && state.mine.some((m) => m.id === current)) sel.value = current;
}

function renderCheck() {
  const limits = checkLimits();
  const center = readCheckCenter();
  const oases = readOases();
  const hasCenter = center.x !== null && center.y !== null;

  let okCount = 0;
  let filled = 0;

  for (const o of oases) {
    const box = $(`#oasis-${o.n}-res`);
    if (!box) continue;

    if (o.x === null || o.y === null) {
      box.className = 'oasis-res';
      box.textContent = '—';
      continue;
    }

    filled += 1;

    if (!hasCenter) {
      box.className = 'oasis-res';
      box.textContent = 'укажите замок';
      continue;
    }

    const r = oasisRule(center.x, center.y, o.x, o.y, limits);
    if (r.ok) okCount += 1;

    const kind = r.onLine ? 'по линии' : 'по диагонали';
    box.className = `oasis-res ${r.ok ? 'ok' : 'bad'}`;
    box.innerHTML = `<b>${r.ok ? 'можно захватить' : 'слишком далеко'}</b><span>${fmtDist(r.d)} кл. · ${kind}, лимит ${r.limit}</span>`;
  }

  const summary = $('#check-summary');
  if (summary) {
    if (!filled) {
      summary.className = 'check-summary';
      summary.textContent = 'Введите координаты оазисов — проверю каждый.';
    } else if (!hasCenter) {
      summary.className = 'check-summary warn';
      summary.textContent = 'Сначала укажите свой замок.';
    } else if (okCount === filled) {
      summary.className = 'check-summary ok';
      summary.textContent = `Все оазисы в зоне захвата — ${okCount} из ${filled}.`;
    } else if (okCount === 0) {
      summary.className = 'check-summary bad';
      summary.textContent = `Ни один оазис не в зоне захвата — 0 из ${filled}.`;
    } else {
      summary.className = 'check-summary warn';
      summary.textContent = `Можно захватить ${okCount} из ${filled}.`;
    }
  }

  renderCheckMap(center, oases, limits);
}

/* ---------- карта ---------- */

const mapView = { x: -20, y: -20, size: 60, selected: null };

function mapSvgEl() {
  return $('#map-svg');
}

function mapPointFromEvent(svg, clientX, clientY) {
  const rect = svg.getBoundingClientRect();
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  const px = (clientX - rect.left) / rect.width;
  const py = (clientY - rect.top) / rect.height;
  return { x: mapView.x + px * mapView.size, y: mapView.y + py * mapView.size };
}

function mapGridStep(size) {
  if (size > 400) return 50;
  if (size > 160) return 20;
  if (size > 70) return 10;
  if (size > 30) return 5;
  return 1;
}

function mapColor(c) {
  if (c.trash) return '#f85149';
  if (c.potential) return '#3fb950';
  if (c.army) return '#f08c29';
  return '#8b9bb0';
}

function renderMap() {
  const svg = mapSvgEl();
  if (!svg) return;

  const { x, y, size } = mapView;
  svg.setAttribute('viewBox', `${x} ${y} ${size} ${size}`);

  const step = mapGridStep(size);
  const startX = Math.floor(x / step) * step;
  const startY = Math.floor(y / step) * step;
  const endX = x + size;
  const endY = y + size;

  const stroke = size > 200 ? 0.5 : 0.15;
  const fontSize = size / 45;
  const r = size / 70;

  let out = `<rect x="${x}" y="${y}" width="${size}" height="${size}" fill="#0f161e"/>`;

  // сетка
  for (let gx = startX; gx <= endX; gx += step) {
    const major = gx % (step * 5) === 0;
    out += `<line x1="${gx}" y1="${y}" x2="${gx}" y2="${endY}" stroke="${major ? '#2c3b4c' : '#1b2531'}" stroke-width="${
      major ? stroke * 2 : stroke
    }" vector-effect="non-scaling-stroke"/>`;
  }
  for (let gy = startY; gy <= endY; gy += step) {
    const major = gy % (step * 5) === 0;
    out += `<line x1="${x}" y1="${gy}" x2="${endX}" y2="${gy}" stroke="${major ? '#2c3b4c' : '#1b2531'}" stroke-width="${
      major ? stroke * 2 : stroke
    }" vector-effect="non-scaling-stroke"/>`;
  }

  // оси
  out += `<line x1="0" y1="${y}" x2="0" y2="${endY}" stroke="#3d5166" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
  out += `<line x1="${x}" y1="0" x2="${endX}" y2="0" stroke="#3d5166" stroke-width="1" vector-effect="non-scaling-stroke"/>`;

  // подписи координат
  const labelStep = step * 5;
  for (let gx = Math.floor(x / labelStep) * labelStep; gx <= endX; gx += labelStep) {
    out += `<text x="${gx + size / 200}" y="${y + fontSize * 1.2}" font-size="${fontSize}" fill="#5c6b7d">${gx}</text>`;
  }
  for (let gy = Math.floor(y / labelStep) * labelStep; gy <= endY; gy += labelStep) {
    out += `<text x="${x + size / 200}" y="${gy - size / 200}" font-size="${fontSize}" fill="#5c6b7d">${gy}</text>`;
  }

  // выбранная клетка
  if (mapView.selected) {
    const s = mapView.selected;
    out += `<rect x="${s.x}" y="${s.y}" width="1" height="1" fill="rgba(240,180,41,0.25)" stroke="#f0b429" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
  }

  // замки
  for (const c of state.castles) {
    out += `<circle cx="${c.x + 0.5}" cy="${c.y + 0.5}" r="${r}" fill="${mapColor(c)}" stroke="#0d1218" stroke-width="${
      r / 4
    }"/>`;
  }

  // мои замки
  for (const m of state.mine) {
    out += `<circle cx="${m.x + 0.5}" cy="${m.y + 0.5}" r="${r * 1.5}" fill="#388bfd" stroke="#0d1218" stroke-width="${
      r / 3
    }"/>`;
    if (size < 45) {
      out += `<text x="${m.x + 0.5}" y="${m.y + 0.5 - r * 2.2}" font-size="${fontSize}" fill="#9ecbff" text-anchor="middle">${esc(
        m.name,
      )}</text>`;
    }
  }

  svg.innerHTML = out;
}

function mapUpdatePick() {
  const box = $('#map-pick');
  const addCastle = $('#map-add-castle');
  const addMine = $('#map-add-mine');

  if (!box) return;

  if (!mapView.selected) {
    box.textContent = 'Клетка не выбрана';
    box.className = 'map-pick';
    if (addCastle) addCastle.disabled = true;
    if (addMine) addMine.disabled = true;
    return;
  }

  const { x, y } = mapView.selected;
  const found = findInBase(x, y);
  const near = nearestMine({ x, y });

  let text = `Клетка ${x}:${y}`;
  if (found.mine) text += ` · ваш замок «${found.mine.name}»`;
  else if (found.castle) text += ' · уже есть в базе';
  if (near) text += ` · до «${near.castle.name}» ${fmtDist(near.d)} кл.`;

  box.textContent = text;
  box.className = 'map-pick active';

  if (addCastle) addCastle.disabled = Boolean(found.castle || found.mine);
  if (addMine) addMine.disabled = Boolean(found.mine);
}

function mapZoom(factor, anchorClient) {
  const svg = mapSvgEl();
  if (!svg) return;

  const oldSize = mapView.size;
  const newSize = Math.min(600, Math.max(8, oldSize * factor));
  if (newSize === oldSize) return;

  if (anchorClient) {
    const rect = svg.getBoundingClientRect();
    const px = rect.width ? (anchorClient.x - rect.left) / rect.width : 0.5;
    const py = rect.height ? (anchorClient.y - rect.top) / rect.height : 0.5;
    const wx = mapView.x + px * oldSize;
    const wy = mapView.y + py * oldSize;
    mapView.x = wx - px * newSize;
    mapView.y = wy - py * newSize;
  } else {
    const cx = mapView.x + oldSize / 2;
    const cy = mapView.y + oldSize / 2;
    mapView.x = cx - newSize / 2;
    mapView.y = cy - newSize / 2;
  }

  mapView.size = newSize;
  renderMap();
}

function mapFit() {
  const points = state.castles.concat(state.mine);
  if (!points.length) {
    mapView.x = -20;
    mapView.y = -20;
    mapView.size = 60;
    renderMap();
    return;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }

  const pad = Math.max(4, (maxX - minX + maxY - minY) * 0.12);
  const size = Math.max(12, Math.max(maxX - minX, maxY - minY) + pad * 2);

  mapView.size = Math.min(600, size);
  mapView.x = (minX + maxX) / 2 - mapView.size / 2;
  mapView.y = (minY + maxY) / 2 - mapView.size / 2;

  renderMap();
}

function mapAddCastle() {
  if (!mapView.selected) return;
  const { x, y } = mapView.selected;

  if (state.castles.some((c) => c.x === x && c.y === y) || state.mine.some((m) => m.x === x && m.y === y)) {
    toast('Эти координаты уже есть в базе');
    return;
  }

  state.castles.push({
    id: uid(),
    x,
    y,
    player: '',
    comment: '',
    army: false,
    trash: false,
    potential: false,
    portal: false,
    oases: false,
  });

  saveState();
  renderAll();
  mapUpdatePick();
  toast(`Замок ${x}:${y} добавлен`);
}

function mapAddMine() {
  if (!mapView.selected) return;
  const { x, y } = mapView.selected;

  if (state.mine.some((m) => m.x === x && m.y === y)) {
    toast('Ваш замок здесь уже есть');
    return;
  }

  state.mine.push({ id: uid(), name: `Замок ${x}:${y}`, x, y, note: '' });
  saveState();
  renderAll();
  mapUpdatePick();
  toast(`Мой замок ${x}:${y} добавлен`);
}

/* ---------- сортировка ---------- */

function labelOf(kind, r) {
  if (kind === 'mine') return r.name || '';
  if (kind === 'castles') return r.player || r.comment || '';
  return r.note || '';
}

function sortRows(rows, kind) {
  const byDist = (a, b) => (a.near ? a.near.d : Infinity) - (b.near ? b.near.d : Infinity);
  const byCoords = (a, b) => a.x - b.x || a.y - b.y;

  switch (ui.sort) {
    case 'coords':
      rows.sort(byCoords);
      break;
    case 'date':
      rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || byCoords(a, b));
      break;
    case 'alpha':
      rows.sort((a, b) => labelOf(kind, a).localeCompare(labelOf(kind, b), 'ru'));
      break;
    default:
      if (kind === 'scouts') {
        rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || byCoords(a, b));
      } else {
        rows.sort(byDist);
      }
  }
}

/* ---------- общий рендер ---------- */

function renderCounts() {
  const set = (sel, n) => {
    const el = $(sel);
    if (el) el.textContent = n;
  };
  set('#count-castles', state.castles.length);
  set('#count-mine', state.mine.length);
  set('#count-candidates', state.castles.filter((c) => c.potential).length);
  set('#count-targets', state.targets.length);
  set('#count-scouts', state.scouts.length);
  set('#count-scout', state.scouts.length);
}

function renderMineNames() {
  const el = $('#mine-names');
  if (!el) return;
  el.innerHTML = state.mine.map((m) => `<option value="${esc(m.name)}"></option>`).join('');
}

function renderAll() {
  renderCounts();
  renderMineNames();
  renderTargets();
  renderScouts();
  renderCastles();
  renderMine();
  renderCandidates();
  renderCheckCastles();
  renderCheck();
  renderMap();
  mapUpdatePick();
}

/* ---------- формы добавления (общие) ---------- */

function buildAddForms() {
  $$('.add-form[data-kind]').forEach((form) => {
    const kind = form.dataset.kind;
    const schema = SCHEMAS[kind];
    if (!schema) return;
    form.innerHTML =
      schema.fields.map((f) => fieldHtml(f, defaultFor(f))).join('') +
      `<button class="btn primary" type="button" data-add="1">${esc(schema.addLabel)}</button>` +
      '<p class="form-error" hidden></p>';
    form.addEventListener('submit', onAddSubmit);
    form.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-add]');
      if (!btn) return;
      e.preventDefault();
      addFromForm(form);
    });
  });
}

function onAddSubmit(e) {
  e.preventDefault();
  addFromForm(e.currentTarget);
}

function addFromForm(form) {
  clearFormError(form);

  const kind = form.dataset.kind;
  const schema = SCHEMAS[kind];
  if (!schema) return;

  const data = readForm(form, schema.fields);

  if (data.x === null || data.y === null) {
    const xRaw = String((form.elements.x && form.elements.x.value) || '');
    const yRaw = String((form.elements.y && form.elements.y.value) || '');
    const pair = xRaw.match(/^\s*(\d+)\s*[:\s;,]\s*(\d+)\s*$/);
    if (pair && !yRaw.trim()) {
      data.x = Number(pair[1]);
      data.y = Number(pair[2]);
    }
  }

  if (data.x === null || data.y === null) {
    showFormError(form, 'Координаты X и Y должны быть числами — заполните оба поля.');
    toast('Проверьте координаты');
    return;
  }

  state[kind].push({ id: uid(), ...data });
  saveState();
  renderAll();
  form.reset();
  toast('Добавлено');
}

/* ---------- мои замки: добавление ---------- */

function addMine() {
  const form = $('#form-mine');
  const nameEl = $('#mine-name');
  const xEl = $('#mine-x');
  const yEl = $('#mine-y');
  const noteEl = $('#mine-note');
  const statusEl = $('#mine-status');

  if (!form || !xEl || !yEl) return;
  clearFormError(form);

  let x = toInt(xEl.value);
  let y = toInt(yEl.value);

  if ((x === null || y === null) && !String(yEl.value).trim()) {
    const pair = String(xEl.value).match(/^\s*(\d+)\s*[:\s;,]\s*(\d+)\s*$/);
    if (pair) {
      x = Number(pair[1]);
      y = Number(pair[2]);
    }
  }

  if (x === null || y === null) {
    showFormError(form, 'Координаты X и Y должны быть числами — заполните оба поля.');
    toast('Проверьте координаты');
    return;
  }

  const name = (nameEl && nameEl.value.trim()) || `Замок ${x}:${y}`;

  state.mine.push({ id: uid(), name, x, y, note: noteEl ? noteEl.value.trim() : '' });
  saveState();
  renderAll();

  if (nameEl) nameEl.value = '';
  xEl.value = '';
  yEl.value = '';
  if (noteEl) noteEl.value = '';
  if (nameEl) nameEl.focus();

  if (statusEl) statusEl.textContent = `Добавлено: ${name} — ${x}:${y}. Всего замков: ${state.mine.length}.`;
  toast(`Замок «${name}» добавлен`);
}

/* ---------- потенциальные замки: добавление ---------- */

function addCandidate() {
  const form = $('#form-candidate');
  const xEl = $('#cand-x');
  const yEl = $('#cand-y');
  const portalEl = $('#cand-portal');
  const oasesEl = $('#cand-oases');
  const statusEl = $('#cand-status');

  if (!form || !xEl || !yEl) return;
  clearFormError(form);

  let x = toInt(xEl.value);
  let y = toInt(yEl.value);

  if ((x === null || y === null) && !String(yEl.value).trim()) {
    const pair = String(xEl.value).match(/^\s*(\d+)\s*[:\s;,]\s*(\d+)\s*$/);
    if (pair) {
      x = Number(pair[1]);
      y = Number(pair[2]);
    }
  }

  if (x === null || y === null) {
    showFormError(form, 'Координаты X и Y должны быть числами — заполните оба поля.');
    toast('Проверьте координаты');
    return;
  }

  const existing = state.castles.find((c) => c.x === x && c.y === y);

  if (existing) {
    existing.potential = true;
    existing.portal = Boolean(portalEl && portalEl.checked);
    existing.oases = Boolean(oasesEl && oasesEl.checked);
  } else {
    state.castles.push({
      id: uid(),
      x,
      y,
      player: '',
      comment: '',
      army: false,
      trash: false,
      potential: true,
      portal: Boolean(portalEl && portalEl.checked),
      oases: Boolean(oasesEl && oasesEl.checked),
    });
  }

  saveState();
  renderAll();

  xEl.value = '';
  yEl.value = '';
  if (portalEl) portalEl.checked = false;
  if (oasesEl) oasesEl.checked = false;
  xEl.focus();

  const total = state.castles.filter((c) => c.potential).length;
  if (statusEl) statusEl.textContent = `Добавлено: ${x}:${y}. Всего потенциальных: ${total}.`;
  toast(`Замок ${x}:${y} добавлен`);
}

/* ---------- замки: массовая загрузка координат ---------- */

// Ключевые слова, которые превращаются в метки.
const TAG_WORDS = [
  { flag: 'army', words: ['армия', 'армии', 'арм', 'войска', 'гарнизон'] },
  { flag: 'trash', words: ['помойка', 'помойки', 'помой', 'мусор', 'пусто', 'пустой'] },
  { flag: 'potential', words: ['потенциал', 'потенциальный', 'потенц', 'кандидат', 'цель'] },
];

function matchTagWord(word) {
  const w = word.toLowerCase().replace(/[.,;:!?()"'«»]/g, '');
  for (const group of TAG_WORDS) {
    if (group.words.includes(w)) return group.flag;
  }
  return null;
}

// Разбирает текст построчно: координаты + свободный комментарий рядом.
function parseBulk(text) {
  const lines = String(text || '').split(/\r?\n/);
  const result = [];

  for (const line of lines) {
    const tokens = line.split(/\s+/).map((t) => t.trim()).filter(Boolean);
    if (!tokens.length) continue;

    const pairs = [];
    const words = [];
    let pending = null;

    for (const tok of tokens) {
      const pair = tok.match(/^(\d+)\s*[:;,\/]\s*(\d+)$/);
      if (pair) {
        pairs.push([Number(pair[1]), Number(pair[2])]);
        pending = null;
        continue;
      }
      if (/^\d+$/.test(tok)) {
        if (pending === null) {
          pending = Number(tok);
        } else {
          pairs.push([pending, Number(tok)]);
          pending = null;
        }
        continue;
      }
      pending = null;
      words.push(tok);
    }

    if (!pairs.length) continue;

    // Слова-метки отделяем от свободного текста.
    const flags = { army: false, trash: false, potential: false };
    const rest = [];

    for (const word of words) {
      const flag = matchTagWord(word);
      if (flag) flags[flag] = true;
      else rest.push(word);
    }

    const comment = rest.join(' ').trim();

    for (const [x, y] of pairs) {
      result.push({ x, y, comment, ...flags });
    }
  }

  return result;
}

function bulkImport() {
  const input = $('#bulk-input');
  const statusEl = $('#bulk-status');
  if (!input) return;

  const rows = parseBulk(input.value);

  if (!rows.length) {
    if (statusEl) statusEl.textContent = 'Не нашёл координат. Пример: 12:34 ферма';
    toast('Координаты не распознаны');
    return;
  }

  let added = 0;
  let skipped = 0;
  let tagged = 0;

  for (const row of rows) {
    const dupCastle = state.castles.some((c) => c.x === row.x && c.y === row.y);
    const dupMine = state.mine.some((m) => m.x === row.x && m.y === row.y);
    if (dupCastle || dupMine) {
      skipped += 1;
      continue;
    }

    if (row.army || row.trash || row.potential) tagged += 1;

    state.castles.push({
      id: uid(),
      x: row.x,
      y: row.y,
      player: '',
      comment: row.comment,
      army: row.army,
      trash: row.trash,
      potential: row.potential,
    });
    added += 1;
  }

  saveState();
  renderAll();

  if (statusEl) {
    statusEl.textContent =
      `Добавлено: ${added}. С метками: ${tagged}. Пропущено дубликатов: ${skipped}. Всего замков: ${state.castles.length}.`;
  }
  toast(`Загружено ${added} из ${rows.length}`);
}

/* ---------- разведка: подсказка ближайшего замка ---------- */

// Ищет координаты во всей базе: замки, мои замки, список разведок.
function findInBase(x, y) {
  return {
    castle: state.castles.find((c) => c.x === x && c.y === y) || null,
    mine: state.mine.find((m) => m.x === x && m.y === y) || null,
    scout: state.scouts.find((s) => s.x === x && s.y === y) || null,
  };
}

function renderScoutDupe(x, y) {
  const box = $('#scout-dupe');
  if (!box) return;

  if (x === null || y === null) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  const found = findInBase(x, y);
  const parts = [];

  if (found.mine) {
    parts.push(`<b>Это ваш замок</b> «${esc(found.mine.name)}»`);
  }

  if (found.castle) {
    const c = found.castle;
    const tags = castleTags(c);
    const details = [];

    details.push(c.player ? `игрок: ${esc(c.player)}` : 'игрок: заброшка');
    if (tags.length) details.push(`метки: ${tags.join(', ')}`);
    if (c.portal) details.push('портал 50 лвл');
    if (c.oases) details.push('оазисы рядом');
    if (c.comment) details.push(`комментарий: ${esc(c.comment)}`);

    const near = nearestMine(c);
    if (near) details.push(`до «${esc(near.castle.name)}» ${fmtDist(near.d)} кл.`);

    parts.push(`<b>Координаты уже есть в базе</b> — ${details.join('; ')}`);
  }

  if (found.scout) {
    parts.push('<b>Уже добавлено в список разведок</b> — запись ждёт подтверждения');
  }

  if (!parts.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }

  box.hidden = false;
  box.className = 'dupe' + (found.scout ? ' dupe-warn' : ' dupe-info');
  box.innerHTML = parts.map((p) => `<span class="dupe-line">${p}</span>`).join('');
}

function updateScoutHints() {
  const box = $('#scout-nearest');
  const xEl = $('#scout-x');
  const yEl = $('#scout-y');
  const x = toInt(xEl ? xEl.value : '');
  const y = toInt(yEl ? yEl.value : '');

  renderScoutDupe(x, y);

  if (!box) return;

  if (x === null || y === null) {
    box.className = 'nearest';
    box.textContent = 'Введите координаты цели';
    return;
  }

  if (!state.mine.length) {
    box.className = 'nearest warn';
    box.textContent = 'Сначала добавьте свой замок на вкладке «Мои замки»';
    return;
  }

  const near = nearestMine({ x, y });
  box.className = 'nearest ok';
  box.innerHTML = `Ближайший замок: <b>${esc(near.castle.name)}</b> — ${fmtDist(near.d)} клеток`;
}

/* ---------- разведка: запись результата ---------- */

function addScout() {
  const form = $('#form-scout');
  const xEl = $('#scout-x');
  const yEl = $('#scout-y');
  const statusEl = $('#scout-status');

  if (!form || !xEl || !yEl) return;
  clearFormError(form);

  let x = toInt(xEl.value);
  let y = toInt(yEl.value);

  if ((x === null || y === null) && !String(yEl.value).trim()) {
    const pair = String(xEl.value).match(/^\s*(\d+)\s*[:\s;,]\s*(\d+)\s*$/);
    if (pair) {
      x = Number(pair[1]);
      y = Number(pair[2]);
    }
  }

  if (x === null || y === null) {
    showFormError(form, 'Координаты X и Y должны быть числами — заполните оба поля.');
    toast('Проверьте координаты');
    return;
  }

  const found = findInBase(x, y);

  if (found.scout) {
    showFormError(form, `Координаты ${x}:${y} уже есть в списке разведок — подтвердите или удалите запись.`);
    toast('Эти координаты уже в разведках');
    return;
  }

  const near = nearestMine({ x, y });

  state.scouts.push({
    id: uid(),
    date: today(),
    x,
    y,
    from: near ? near.castle.name : '',
    dist: near ? Number(near.d.toFixed(1)) : null,
    army: false,
    trash: false,
    potential: false,
    done: false,
  });

  saveState();
  renderAll();

  xEl.value = '';
  yEl.value = '';
  updateScoutHints();
  xEl.focus();

  const known = found.castle || found.mine;
  if (statusEl) {
    const base = near
      ? `Добавлено: ${x}:${y}. Отправляйте разведку из «${near.castle.name}» (${fmtDist(near.d)} кл.).`
      : `Добавлено: ${x}:${y}. Своих замков нет — откуда отправлять, не подскажу.`;
    statusEl.textContent = known
      ? `${base} Координаты уже были в базе — после подтверждения данные обновятся.`
      : `${base} Результат внесите кнопкой ✓ в списке.`;
  }
  toast(known ? `Координаты ${x}:${y} добавлены (уже были в базе)` : `Координаты ${x}:${y} добавлены`);
}

/* ---------- разведка: подтверждение и перенос в Замки ---------- */

function confirmScout(id) {
  const idx = state.scouts.findIndex((s) => s.id === id);
  if (idx === -1) return;

  const s = state.scouts[idx];

  const commentParts = [];
  if (s.from) commentParts.push(`разведка из «${s.from}»`);
  if (s.dist !== null && s.dist !== undefined) commentParts.push(`${fmtDist(s.dist)} кл.`);

  const exists = state.castles.find((c) => c.x === s.x && c.y === s.y);
  if (exists) {
    exists.army = Boolean(s.army);
    exists.trash = Boolean(s.trash);
    exists.potential = Boolean(s.potential);
  } else {
    state.castles.push({
      id: uid(),
      x: s.x,
      y: s.y,
      player: '',
      comment: commentParts.join(', '),
      army: Boolean(s.army),
      trash: Boolean(s.trash),
      potential: Boolean(s.potential),
      portal: false,
      oases: false,
    });
  }

  state.scouts.splice(idx, 1);
  saveState();
  renderAll();

  toast(
    s.potential
      ? `Замок ${s.x}:${s.y} перенесён в «Замки» и в «Потенциальные»`
      : `Замок ${s.x}:${s.y} перенесён в «Замки»`,
  );
}

/* ---------- редактирование ---------- */

let editCtx = null;

function openEdit(kind, id) {
  const item = listFor(kind).find((i) => i.id === id);
  if (!item) return;

  const schema = SCHEMAS[kind];
  if (!schema) return;

  editCtx = { kind, id };
  const title = $('#edit-title');
  if (title) title.textContent = schema.title;

  const form = $('#edit-form');
  if (!form) return;

  form.innerHTML =
    schema.fields.map((f) => fieldHtml(f, item[f.name])).join('') +
    `<div class="modal-actions"><button type="button" class="btn ghost" data-close>Отмена</button><button type="button" class="btn primary" id="edit-save">Сохранить</button></div>`;

  const modal = $('#modal-edit');
  if (modal) modal.hidden = false;

  const first = form.querySelector('input, select');
  if (first) first.focus();
}

function closeEdit() {
  const modal = $('#modal-edit');
  if (modal) modal.hidden = true;
  editCtx = null;
}

function saveEdit() {
  if (!editCtx) return;

  const { kind, id } = editCtx;
  const item = listFor(kind).find((i) => i.id === id);
  if (!item) return;

  const form = $('#edit-form');
  if (!form) return;

  const data = readForm(form, SCHEMAS[kind].fields);

  if (data.x === null || data.y === null) {
    toast('Координаты должны быть числами');
    return;
  }

  Object.assign(item, data);
  closeEdit();
  saveState();
  renderAll();
  toast('Сохранено');
}

/* ---------- действия в строках ---------- */

function onRowAction(act, kind, id) {
  const list = listFor(kind);
  if (!Array.isArray(list)) return;

  if (act === 'edit') {
    openEdit(kind, id);
    return;
  }

  if (act === 'confirm') {
    confirmScout(id);
    return;
  }

  if (act === 'del') {
    const idx = list.findIndex((item) => item.id === id);
    if (idx === -1) return;
    list.splice(idx, 1);
    saveState();
    renderAll();
    toast('Удалено');
    return;
  }

  if (act === 'done') {
    const idx = state.targets.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const t = state.targets[idx];
    state.targets.splice(idx, 1);
    state.scouts.push({
      id: uid(),
      date: today(),
      x: t.x,
      y: t.y,
      army: t.army,
      trash: t.trash,
      from: t.from,
      result: 'success',
      note: t.note,
    });
    saveState();
    renderAll();
    toast('Цель перенесена в историю');
  }
}

/* ---------- экспорт / импорт ---------- */

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

const CSV_COLUMNS = {
  castles: [
    ['X', (r) => r.x],
    ['Y', (r) => r.y],
    ['Игрок', (r) => r.player],
    ['Комментарий', (r) => r.comment],
    ['Армия', (r) => (r.army ? 'да' : 'нет')],
    ['Помойка', (r) => (r.trash ? 'да' : 'нет')],
    ['Потенциальный', (r) => (r.potential ? 'да' : 'нет')],
    ['До моего', (r) => (r.near ? fmtDist(r.near.d) : '')],
  ],
  mine: [
    ['Название', (r) => r.name],
    ['X', (r) => r.x],
    ['Y', (r) => r.y],
    ['Заметка', (r) => r.note],
  ],
  candidates: [
    ['X', (r) => r.x],
    ['Y', (r) => r.y],
    ['Портал 50 лвл', (r) => (r.portal ? 'да' : 'нет')],
    ['Оазисы рядом', (r) => (r.oases ? 'да' : 'нет')],
    ['До моего', (r) => (r.near ? fmtDist(r.near.d) : '')],
  ],
  targets: [
    ['X', (r) => r.x],
    ['Y', (r) => r.y],
    ['Откуда', (r) => r.from],
    ['Армия', (r) => r.army],
    ['Помойка', (r) => (r.trash ? 'да' : 'нет')],
    ['Заметка', (r) => r.note],
  ],
  scouts: [
    ['Дата', (r) => r.date],
    ['X', (r) => r.x],
    ['Y', (r) => r.y],
    ['Откуда', (r) => r.from],
    ['До моего', (r) => (r.dist === null || r.dist === undefined ? '' : fmtDist(r.dist))],
    ['Есть армия', (r) => (r.army ? 'да' : 'нет')],
    ['Помойка', (r) => (r.trash ? 'да' : 'нет')],
    ['В потенциальные', (r) => (r.potential ? 'да' : 'нет')],
  ],
};

function csvFor(kind) {
  const cols = CSV_COLUMNS[kind];
  if (!cols) return '';
  const rows = state[kind].map((r) => ({ ...r, near: nearestMine(r) }));
  const lines = [cols.map(([title]) => title)];
  for (const row of rows) lines.push(cols.map(([, get]) => get(row)));
  return (
    '\ufeff' +
    lines.map((line) => line.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n')
  );
}

/* ---------- демо ---------- */

function demoState() {
  return {
    castles: [
      { id: uid(), x: 12, y: 34, player: 'Frost', comment: 'Ферма, 15к ресурсов', army: false, trash: true, potential: false },
      { id: uid(), x: 18, y: 40, player: 'Kraft', comment: '', army: false, trash: false, potential: false },
      { id: uid(), x: 45, y: 20, player: 'Mira', comment: 'Оазис с бонусом на дерево', army: true, trash: false, potential: true },
      { id: uid(), x: 60, y: 70, player: 'DarkLord', comment: 'Крупный игрок, стены 10', army: true, trash: false, potential: false },
      { id: uid(), x: 5, y: 8, player: 'nobody', comment: '', army: false, trash: true, potential: false },
      { id: uid(), x: 30, y: 55, player: 'Sven', comment: 'Ферма 8к', army: false, trash: true, potential: false },
      { id: uid(), x: 80, y: 90, player: '', comment: '', army: false, trash: false, potential: true },
      { id: uid(), x: 22, y: 18, player: 'Grim', comment: 'Город, гарнизон', army: true, trash: false, potential: false },
    ],
    mine: [
      { id: uid(), name: 'Столица', x: 0, y: 0, note: 'главный замок' },
      { id: uid(), name: 'Ферма-2', x: 40, y: 15, note: '' },
      { id: uid(), name: 'Аванпост', x: 25, y: 60, note: 'граница' },
    ],
    candidates: [
      { id: uid(), x: 33, y: 44, portal: true, oases: false },
      { id: uid(), x: 70, y: 12, portal: false, oases: true },
      { id: uid(), x: 15, y: 70, portal: true, oases: true },
    ],
    targets: [
      { id: uid(), x: 12, y: 34, from: 'Столица', army: '50 топоров', trash: true, note: 'ферма' },
      { id: uid(), x: 60, y: 70, from: 'Ферма-2', army: '20 мечей', trash: false, note: 'разведка боем' },
    ],
    scouts: [
      { id: uid(), date: '2026-12-20', x: 12, y: 34, from: 'Столица', dist: 36.1, army: true, trash: true, potential: false },
      { id: uid(), date: '2026-12-21', x: 60, y: 70, from: 'Ферма-2', dist: 58.5, army: false, trash: false, potential: true },
      { id: uid(), date: '2026-12-22', x: 30, y: 55, from: 'Аванпост', dist: 7.1, army: false, trash: false, potential: false },
    ],
  };
}

/* ============================================================
   СИНХРОНИЗАЦИЯ С ОБЛАКОМ
   ============================================================ */

const SYNC_STORE = 'tw3-sync-config-v1';

const sync = {
  provider: 'jsonbin',
  key: '',
  binId: '',
  url: '',
  auto: false,
  busy: false,
  timer: null,
  pollTimer: null,
};

function loadSyncConfig() {
  try {
    const raw = localStorage.getItem(SYNC_STORE);
    if (!raw) return;
    const cfg = JSON.parse(raw);
    if (cfg && typeof cfg === 'object') Object.assign(sync, cfg);
  } catch (err) {
    /* хранилище недоступно */
  }
}

function saveSyncConfig() {
  try {
    localStorage.setItem(
      SYNC_STORE,
      JSON.stringify({
        provider: sync.provider,
        key: sync.key,
        binId: sync.binId,
        url: sync.url,
        auto: sync.auto,
      }),
    );
  } catch (err) {
    /* хранилище недоступно */
  }
}

function syncReady() {
  if (sync.provider === 'jsonbin') return Boolean(sync.key && sync.binId);
  return Boolean(sync.url);
}

function syncStatus(msg, kind) {
  const el = $('#sync-status');
  if (!el) return;
  el.textContent = msg;
  el.className = 'sync-status' + (kind ? ` ${kind}` : '');
}

async function syncRequest(method, url, body, extraHeaders) {
  if (typeof fetch !== 'function') {
    throw new Error('в этом окне нет доступа к сети — откройте приложение на хостинге');
  }

  const headers = { 'Content-Type': 'application/json' };
  if (sync.provider === 'jsonbin') headers['X-Master-Key'] = sync.key;
  if (extraHeaders) Object.assign(headers, extraHeaders);

  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function syncCreate() {
  if (sync.provider !== 'jsonbin') {
    syncStatus('Создание доступно только для JSONBin', 'err');
    return;
  }
  if (!sync.key) {
    syncStatus('Сначала вставьте ключ доступа', 'err');
    return;
  }

  syncStatus('Создаю хранилище…');
  try {
    const data = await syncRequest('POST', 'https://api.jsonbin.io/v3/b', snapshot(), {
      'X-Bin-Name': 'tw3-castle-base',
      'X-Bin-Private': 'true',
    });
    const id = data && data.metadata && data.metadata.id;
    if (!id) throw new Error('сервер не вернул ID');

    sync.binId = id;
    saveSyncConfig();

    const input = $('#sync-bin');
    if (input) input.value = id;

    syncStatus(`Хранилище создано: ${id}. Скопируйте ID на другие устройства.`, 'ok');
  } catch (err) {
    syncStatus(`Не удалось создать: ${err.message}`, 'err');
  }
}

async function syncPush(silent) {
  if (!syncReady()) {
    if (!silent) syncStatus('Заполните ключ и ID хранилища', 'err');
    return;
  }
  if (sync.busy) return;

  sync.busy = true;
  if (!silent) syncStatus('Отправляю на сервер…');

  try {
    const url = sync.provider === 'jsonbin' ? `https://api.jsonbin.io/v3/b/${sync.binId}` : sync.url;
    await syncRequest('PUT', url, snapshot());
    syncStatus(`Сохранено на сервере — ${new Date().toLocaleTimeString('ru-RU')}`, 'ok');
  } catch (err) {
    syncStatus(`Ошибка отправки: ${err.message}`, 'err');
  } finally {
    sync.busy = false;
  }
}

// Забирает данные с сервера, если там версия новее локальной.
async function syncPull(manual) {
  if (!syncReady()) {
    if (manual) syncStatus('Заполните ключ и ID хранилища', 'err');
    return false;
  }
  if (sync.busy) return false;

  sync.busy = true;
  if (manual) syncStatus('Загружаю с сервера…');

  let needPush = false;

  try {
    const url = sync.provider === 'jsonbin' ? `https://api.jsonbin.io/v3/b/${sync.binId}/latest` : sync.url;
    const data = await syncRequest('GET', url);
    const payload = sync.provider === 'jsonbin' ? data.record : data;

    const remoteAt = Number(payload && payload.updatedAt) || 0;

    // Защита: пустой сервер не должен затирать локальные данные.
    const remoteEmpty =
      !payload || KEYS.every((k) => !Array.isArray(payload[k]) || payload[k].length === 0);
    const localEmpty = isEmpty();

    if (remoteEmpty && !localEmpty) {
      needPush = true;
      syncStatus('На сервере пусто — ваши данные сохранены и отправлены на сервер', 'ok');
      if (manual) toast('Данные не тронуты, отправлены на сервер');
      return false;
    }

    // Принудительная загрузка — всегда. Автоматическая — только если сервер новее.
    if (manual || remoteAt > lastChangeAt) {
      backupLocal();
      applyState(payload);
      lastChangeAt = remoteAt || Date.now();
      saveLocal();
      renderAll();

      syncStatus(`Данные обновлены с сервера — ${new Date().toLocaleTimeString('ru-RU')}`, 'ok');
      if (manual) toast('Данные загружены с сервера');
      return true;
    }

    if (manual) {
      syncStatus('На сервере нет изменений новее ваших', 'ok');
      toast('Данные уже актуальны');
    }
    return false;
  } catch (err) {
    if (manual) syncStatus(`Ошибка загрузки: ${err.message}`, 'err');
    return false;
  } finally {
    sync.busy = false;
    if (needPush) syncPush(true);
  }
}

function scheduleSync() {
  if (!sync.auto || !syncReady()) return;

  clearTimeout(sync.timer);
  sync.timer = setTimeout(() => {
    if (sync.busy) {
      scheduleSync();
      return;
    }
    syncPush(true);
  }, 1500);
}

// Опрос сервера: подтягивает чужие изменения, пока вкладка открыта.
function startAutoPoll() {
  if (sync.pollTimer) clearInterval(sync.pollTimer);

  sync.pollTimer = setInterval(() => {
    if (!sync.auto || !syncReady() || sync.busy) return;
    if (document.visibilityState !== 'visible') return;
    syncPull(false);
  }, 15000);
}

/* ============================================================
   ПОДКЛЮЧЕНИЕ ИНТЕРФЕЙСА
   ============================================================ */

function init() {
  buildAddForms();

  /* --- вкладки --- */
  const tabs = $('#tabs');
  if (tabs) {
    tabs.addEventListener('click', (e) => {
      const btn = e.target.closest('.tab');
      if (!btn) return;
      ui.tab = btn.dataset.tab;
      $$('.tab').forEach((t) => t.classList.toggle('is-active', t === btn));
      $$('.panel').forEach((p) => p.classList.toggle('is-active', p.id === `panel-${ui.tab}`));

    });
  }

  /* --- мои замки: кнопка и форма --- */
  const mineForm = $('#form-mine');
  if (mineForm) {
    mineForm.addEventListener('submit', (e) => {
      e.preventDefault();
      addMine();
    });
  }

  const mineAdd = $('#mine-add');
  if (mineAdd) {
    mineAdd.addEventListener('click', (e) => {
      e.preventDefault();
      addMine();
    });
  }

  /* --- потенциальные замки: кнопка и форма --- */
  const candForm = $('#form-candidate');
  if (candForm) {
    candForm.addEventListener('submit', (e) => {
      e.preventDefault();
      addCandidate();
    });
  }

  const candAdd = $('#cand-add');
  if (candAdd) {
    candAdd.addEventListener('click', (e) => {
      e.preventDefault();
      addCandidate();
    });
  }

  /* --- карта: перетаскивание, масштаб, выбор клетки --- */
  const mapSvg = mapSvgEl();
  if (mapSvg) {
    let dragging = false;
    let moved = false;
    let lastX = 0;
    let lastY = 0;
    const pointers = new Map();
    let pinchStart = 0;
    let pinchSize = 0;

    mapSvg.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      mapSvg.setPointerCapture(e.pointerId);

      if (pointers.size === 1) {
        dragging = true;
        moved = false;
        lastX = e.clientX;
        lastY = e.clientY;
      } else if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        pinchStart = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        pinchSize = mapView.size;
        dragging = false;
      }
    });

    mapSvg.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2 && pinchStart > 0) {
        const pts = Array.from(pointers.values());
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (d > 0) {
          const factor = pinchStart / d;
          const target = Math.min(600, Math.max(8, pinchSize * factor));
          const cx = mapView.x + mapView.size / 2;
          const cy = mapView.y + mapView.size / 2;
          mapView.size = target;
          mapView.x = cx - target / 2;
          mapView.y = cy - target / 2;
          renderMap();
        }
        moved = true;
        return;
      }

      if (!dragging) return;

      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;

      const rect = mapSvg.getBoundingClientRect();
      if (!rect.width) return;

      mapView.x -= (dx * mapView.size) / rect.width;
      mapView.y -= (dy * mapView.size) / rect.height;

      lastX = e.clientX;
      lastY = e.clientY;
      renderMap();
    });

    const endPointer = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = 0;
      if (pointers.size === 0) dragging = false;
    };

    mapSvg.addEventListener('pointerup', endPointer);
    mapSvg.addEventListener('pointercancel', endPointer);

    mapSvg.addEventListener('click', (e) => {
      if (moved) {
        moved = false;
        return;
      }
      const pt = mapPointFromEvent(mapSvg, e.clientX, e.clientY);
      mapView.selected = { x: Math.floor(pt.x), y: Math.floor(pt.y) };
      renderMap();
      mapUpdatePick();
    });

    mapSvg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        mapZoom(e.deltaY > 0 ? 1.15 : 0.87, { x: e.clientX, y: e.clientY });
      },
      { passive: false },
    );
  }

  const mapZoomIn = $('#map-zoom-in');
  if (mapZoomIn) mapZoomIn.addEventListener('click', () => mapZoom(0.75));

  const mapZoomOut = $('#map-zoom-out');
  if (mapZoomOut) mapZoomOut.addEventListener('click', () => mapZoom(1.33));

  const mapFitBtn = $('#map-fit');
  if (mapFitBtn) mapFitBtn.addEventListener('click', () => mapFit());

  const mapAddCastleBtn = $('#map-add-castle');
  if (mapAddCastleBtn) mapAddCastleBtn.addEventListener('click', () => mapAddCastle());

  const mapAddMineBtn = $('#map-add-mine');
  if (mapAddMineBtn) mapAddMineBtn.addEventListener('click', () => mapAddMine());

  /* --- проверка оазисов --- */
  const checkCastle = $('#check-castle');
  if (checkCastle) {
    checkCastle.addEventListener('change', (e) => {
      const m = state.mine.find((x) => x.id === e.target.value);
      if (!m) return;
      const xEl = $('#check-x');
      const yEl = $('#check-y');
      if (xEl) xEl.value = m.x;
      if (yEl) yEl.value = m.y;
      renderCheck();
    });
  }

  [
    '#check-x',
    '#check-y',
    '#check-line',
    '#check-diag',
    '#oasis-1-x',
    '#oasis-1-y',
    '#oasis-2-x',
    '#oasis-2-y',
    '#oasis-3-x',
    '#oasis-3-y',
  ].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', renderCheck);
  });

  /* --- замки: свернуть / развернуть все группы --- */
  const collapseAll = $('#groups-collapse');
  if (collapseAll) {
    collapseAll.addEventListener('click', (e) => {
      e.preventDefault();
      ui.collapsed = new Set(state.mine.map((m) => m.id));
      renderCastles();
    });
  }

  const expandAll = $('#groups-expand');
  if (expandAll) {
    expandAll.addEventListener('click', (e) => {
      e.preventDefault();
      ui.collapsed = new Set();
      renderCastles();
    });
  }

  /* --- замки: массовая загрузка координат --- */
  const bulkAdd = $('#bulk-add');
  if (bulkAdd) {
    bulkAdd.addEventListener('click', (e) => {
      e.preventDefault();
      bulkImport();
    });
  }

  const bulkClear = $('#bulk-clear');
  if (bulkClear) {
    bulkClear.addEventListener('click', (e) => {
      e.preventDefault();
      const input = $('#bulk-input');
      if (input) input.value = '';
      const statusEl = $('#bulk-status');
      if (statusEl) statusEl.textContent = '';
    });
  }

  /* --- разведка: кнопка, форма и живая подсказка --- */
  const scoutForm = $('#form-scout');
  if (scoutForm) {
    scoutForm.addEventListener('submit', (e) => {
      e.preventDefault();
      addScout();
    });
  }

  const scoutAdd = $('#scout-add');
  if (scoutAdd) {
    scoutAdd.addEventListener('click', (e) => {
      e.preventDefault();
      addScout();
    });
  }

  ['#scout-x', '#scout-y'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', updateScoutHints);
  });

  /* --- замки: правка комментария прямо в строке --- */
  document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-inline="comment"]');
    if (!el) return;

    const kind = el.dataset.kind;
    const list = state[kind];
    if (!Array.isArray(list)) return;

    const item = list.find((i) => i.id === el.dataset.id);
    if (!item) return;

    if (kind === 'mine') item.note = el.value;
    else item.comment = el.value;

    saveState();
  });

  /* --- замки: метки прямо в строке --- */
  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-tag]');
    if (!el) return;

    const item = state.castles.find((i) => i.id === el.dataset.id);
    if (!item) return;

    item[el.dataset.tag] = el.checked;
    saveState();
    renderCastles();
  });

  /* --- разведка: галочки в строках --- */
  document.addEventListener('change', (e) => {
    const box = e.target.closest('.row-check');
    if (!box) return;

    const item = state.scouts.find((s) => s.id === box.dataset.id);
    if (!item) return;

    item[box.dataset.flag] = box.checked;
    saveState();
  });

  /* --- редактирование --- */
  const editForm = $('#edit-form');
  if (editForm) {
    editForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveEdit();
    });

    editForm.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      saveEdit();
    });
  }

  /* --- клики по строкам и модалкам --- */
  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      const modal = closeBtn.closest('.modal');
      if (modal) modal.hidden = true;
      if (modal && modal.id === 'modal-edit') editCtx = null;
      return;
    }

    if (e.target.closest('#edit-save')) {
      e.preventDefault();
      saveEdit();
      return;
    }

    // Сворачивание группы по моему замку.
    const groupRow = e.target.closest('tr.group-mine[data-group]');
    if (groupRow && !e.target.closest('[data-act]')) {
      const id = groupRow.dataset.group;
      if (ui.collapsed.has(id)) ui.collapsed.delete(id);
      else ui.collapsed.add(id);
      renderCastles();
      return;
    }

    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    onRowAction(btn.dataset.act, btn.dataset.kind, btn.dataset.id);
  });

  const editModal = $('#modal-edit');
  if (editModal) {
    editModal.addEventListener('click', (e) => {
      if (e.target === editModal) closeEdit();
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeEdit();
  });

  /* --- синхронизация --- */
  loadSyncConfig();

  const syncModal = $('#modal-sync');

  const fillSyncForm = () => {
    const provider = $('#sync-provider');
    const key = $('#sync-key');
    const bin = $('#sync-bin');
    const url = $('#sync-url');
    const auto = $('#sync-auto');

    if (provider) provider.value = sync.provider;
    if (key) key.value = sync.key;
    if (bin) bin.value = sync.binId;
    if (url) url.value = sync.url;
    if (auto) auto.checked = sync.auto;

    const jsonbinFields = $('#sync-jsonbin-fields');
    const customField = $('#sync-custom-field');
    if (jsonbinFields) jsonbinFields.hidden = sync.provider !== 'jsonbin';
    if (customField) customField.hidden = sync.provider !== 'custom';
  };

  const btnSync = $('#btn-sync');
  if (btnSync) {
    btnSync.addEventListener('click', () => {
      fillSyncForm();
      if (syncModal) syncModal.hidden = false;
      syncStatus(
        syncReady()
          ? 'Подключено. Можно отправлять и загружать данные.'
          : 'Введите ключ и ID хранилища, чтобы включить облако.',
        syncReady() ? 'ok' : '',
      );
    });
  }

  const syncProvider = $('#sync-provider');
  if (syncProvider) {
    syncProvider.addEventListener('change', (e) => {
      sync.provider = e.target.value;
      saveSyncConfig();
      fillSyncForm();
    });
  }

  const syncKey = $('#sync-key');
  if (syncKey) {
    syncKey.addEventListener('input', (e) => {
      sync.key = e.target.value.trim();
      saveSyncConfig();
    });
  }

  const syncBin = $('#sync-bin');
  if (syncBin) {
    syncBin.addEventListener('input', (e) => {
      sync.binId = e.target.value.trim();
      saveSyncConfig();
    });
  }

  const syncUrl = $('#sync-url');
  if (syncUrl) {
    syncUrl.addEventListener('input', (e) => {
      sync.url = e.target.value.trim();
      saveSyncConfig();
    });
  }

  const syncAuto = $('#sync-auto');
  if (syncAuto) {
    syncAuto.addEventListener('change', (e) => {
      sync.auto = e.target.checked;
      saveSyncConfig();

      if (sync.auto) {
        startAutoPoll();
        syncStatus('Автосинхронизация включена: отправка после правок и проверка сервера каждые 15 секунд', 'ok');
        syncPull(false);
      } else {
        if (sync.pollTimer) clearInterval(sync.pollTimer);
        sync.pollTimer = null;
        syncStatus('Автосинхронизация выключена', 'ok');
      }
    });
  }

  /* --- резервная копия --- */
  const backupSave = $('#backup-save');
  if (backupSave) backupSave.addEventListener('click', () => backupDownload());

  const backupRestoreBtn = $('#backup-restore');
  if (backupRestoreBtn) {
    backupRestoreBtn.addEventListener('click', () => {
      if (restoreBackup()) {
        backupStatus('Восстановлена предыдущая версия данных', 'ok');
        toast('Данные восстановлены');
      } else {
        backupStatus('Предыдущей версии нет', 'err');
      }
    });
  }

  const backupLoad = $('#backup-load');
  if (backupLoad) {
    backupLoad.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          backupLocal();
          applyState(parsed);
          saveState();
          renderAll();
          backupStatus('Копия загружена', 'ok');
          toast('Данные восстановлены из файла');
        } catch (err) {
          backupStatus('Не удалось прочитать файл', 'err');
          toast('Файл повреждён или это не JSON');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
  }

  const syncCreateBtn = $('#sync-create');
  if (syncCreateBtn) syncCreateBtn.addEventListener('click', () => syncCreate());

  const syncPushBtn = $('#sync-push');
  if (syncPushBtn) syncPushBtn.addEventListener('click', () => syncPush(false));

  const syncPullBtn = $('#sync-pull');
  if (syncPullBtn) syncPullBtn.addEventListener('click', () => syncPull(true));

  // Вернулись на вкладку — сразу проверяем сервер.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!sync.auto || !syncReady() || sync.busy) return;
    syncPull(false);
  });

  window.addEventListener('focus', () => {
    if (!sync.auto || !syncReady() || sync.busy) return;
    syncPull(false);
  });

  if (syncModal) {
    syncModal.addEventListener('click', (e) => {
      if (e.target === syncModal) syncModal.hidden = true;
    });
  }

  /* --- старт --- */
  const saved = loadState();
  applyState(saved || emptyState());
  if (saved && Number(saved.updatedAt)) lastChangeAt = Number(saved.updatedAt);

  // Если данные пропали, но есть локальная копия — возвращаем её.
  if (isEmpty() && restoreBackup()) {
    toast('Данные восстановлены из локальной копии');
  }

  renderAll();

  // На вкладке «Проверка» сразу подставляем первый свой замок.
  const checkSel = $('#check-castle');
  if (checkSel && state.mine.length && !checkSel.value) {
    checkSel.value = state.mine[0].id;
    const cx = $('#check-x');
    const cy = $('#check-y');
    if (cx) cx.value = state.mine[0].x;
    if (cy) cy.value = state.mine[0].y;
    renderCheck();
  }

  // Автосинхронизация: подтягиваем сервер при запуске и включаем опрос.
  if (sync.auto && syncReady()) {
    startAutoPoll();
    syncPull(false).then((pulled) => {
      if (!pulled) syncPush(true);
    });
  }
}

window.addEventListener('error', (e) => {
  const box = $('#js-error');
  if (!box) return;
  box.hidden = false;
  box.textContent = `Ошибка в приложении: ${e.message || 'неизвестно'}`;
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
