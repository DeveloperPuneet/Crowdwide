// Event banners (countdown, local times) and the event tools in the admin panel.
(function () {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');

  const countdowns = document.querySelectorAll('[data-countdown]');
  const tick = () => countdowns.forEach((el) => {
    const left = Math.max(0, new Date(el.dataset.countdown) - Date.now());
    const days = Math.floor(left / 86400000);
    const hours = Math.floor(left / 3600000) % 24;
    const minutes = Math.floor(left / 60000) % 60;
    el.textContent = left ? `${el.dataset.countdownLabel} ${days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${Math.max(1, minutes)}m`}` : 'time is up';
  });
  if (countdowns.length) { tick(); setInterval(tick, 30000); }

  document.querySelectorAll('[data-local-time]').forEach((el) => {
    el.textContent = new Date(el.dateTime).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  });

  // Date boxes show the admin's local time; the exact instant is sent alongside.
  document.querySelectorAll('input[data-utc]').forEach((input) => {
    if (!input.dataset.utc) return;
    const d = new Date(input.dataset.utc);
    input.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  });
  document.querySelectorAll('.event-form').forEach((form) => form.addEventListener('submit', () => {
    form.querySelectorAll('input[type="datetime-local"]').forEach((input) => {
      let hidden = input.nextElementSibling;
      if (!hidden || hidden.name !== `${input.name}Iso`) {
        hidden = Object.assign(document.createElement('input'), { type: 'hidden', name: `${input.name}Iso` });
        input.after(hidden);
      }
      hidden.value = input.value ? new Date(input.value).toISOString() : '';
    });
  }));

  document.addEventListener('change', (event) => {
    const input = event.target.closest('[data-slot-input]');
    const preview = input?.parentElement.querySelector('[data-slot-preview]');
    if (!preview || !input.files?.[0]) return;
    preview.src = URL.createObjectURL(input.files[0]);
    preview.hidden = false;
  });

  // Live preview of the email formatting. Built with DOM nodes (never innerHTML from typed text).
  const SIZES = { small: '12px', large: '19px', xl: '25px' };
  const TOKEN = /\[(\/?)(b|i|u|center|color|bg|size|link|button)(?:=([^\]\s]{1,500}))?\]/gi;
  function paint(text, into) {
    const stack = [into];
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      const [raw, closing, name, value = ''] = match;
      const tag = name.toLowerCase();
      stack[stack.length - 1].append(text.slice(last, match.index));
      last = match.index + raw.length;
      if (closing) {
        if (stack.length > 1 && stack[stack.length - 1].dataset.tag === tag) stack.pop();
        continue;
      }
      const el = document.createElement({ b: 'strong', i: 'em', u: 'u' }[tag] || 'span');
      el.dataset.tag = tag;
      if (tag === 'color') el.style.color = value;
      if (tag === 'bg') el.style.backgroundColor = value;
      if (tag === 'size') el.style.fontSize = SIZES[value] || '';
      if (tag === 'center') el.className = 'mail-center';
      if (tag === 'link') el.className = 'mail-link';
      if (tag === 'button') el.className = 'mail-button';
      stack[stack.length - 1].append(el);
      stack.push(el);
    }
    stack[stack.length - 1].append(text.slice(last));
  }
  function preview(box) {
    const field = document.getElementById(box.dataset.mailPreview);
    box.replaceChildren();
    box.hidden = !field.value.trim();
    field.value.split(/\n{2,}/).forEach((block) => {
      const heading = /^#{1,2} /.exec(block);
      const list = block.split('\n').every((line) => line.startsWith('- '));
      const el = document.createElement(list ? 'ul' : heading ? 'h3' : 'p');
      if (list) block.split('\n').forEach((line) => { const li = document.createElement('li'); paint(line.slice(2), li); el.append(li); });
      else paint(heading ? block.slice(heading[0].length) : block, el);
      box.append(el);
    });
  }
  document.querySelectorAll('[data-mail-preview]').forEach((box) => {
    preview(box);
    document.getElementById(box.dataset.mailPreview).addEventListener('input', () => preview(box));
  });

  function insert(field, before, after, fallback) {
    const { selectionStart: start, selectionEnd: end, value } = field;
    const selected = value.slice(start, end) || fallback;
    field.setRangeText(before + selected + after, start, end);
    field.setSelectionRange(start + before.length, start + before.length + selected.length);
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  document.querySelectorAll('[data-mail-toolbar]').forEach((bar) => {
    const field = document.getElementById(bar.dataset.mailToolbar);
    bar.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      const { wrap, wrapUrl, prefix } = button.dataset;
      if (wrap) insert(field, `[${wrap}]`, `[/${wrap}]`, 'text');
      if (prefix) {
        const at = field.value.lastIndexOf('\n', field.selectionStart - 1) + 1;
        field.setRangeText(prefix, at, at, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.focus();
      }
      if (wrapUrl) {
        const url = window.prompt('Web address (https://…)', 'https://');
        if (url && /^https?:\/\/[^\s\]]+$/.test(url)) insert(field, `[${wrapUrl}=${url}]`, `[/${wrapUrl}]`, wrapUrl === 'button' ? 'Open' : 'link text');
      }
    });
    bar.addEventListener('change', (event) => {
      const { wrapSelect, wrapColor } = event.target.dataset;
      if (wrapSelect && event.target.value) { insert(field, `[${wrapSelect}=${event.target.value}]`, `[/${wrapSelect}]`, 'text'); event.target.value = ''; }
      if (wrapColor) insert(field, `[${wrapColor}=${event.target.value}]`, `[/${wrapColor}]`, 'text');
    });
  });
})();
