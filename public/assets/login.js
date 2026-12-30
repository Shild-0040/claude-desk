(function () {
  'use strict';
  var form = document.getElementById('loginForm');
  var input = document.getElementById('password');
  var field = document.getElementById('field');
  var message = document.getElementById('formMessage');
  var submit = document.getElementById('submitBtn');
  var reveal = document.getElementById('revealBtn');
  var caps = document.getElementById('capsHint');
  var label = submit.querySelector('.submit-label');
  var busy = false;

  function setMessage(text, kind) {
    message.textContent = text || '';
    message.className = 'message' + (kind === 'ok' ? ' ok' : '');
  }
  function setBusy(state) {
    busy = state;
    submit.classList.toggle('busy', state);
    submit.disabled = state;
    input.readOnly = state;
    label.textContent = state ? '正在验证…' : '进入工作台';
  }
  function flagError() {
    field.classList.remove('has-error');
    // restart the shake animation
    void field.offsetWidth;
    field.classList.add('has-error');
  }

  reveal.addEventListener('click', function () {
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', show ? 'true' : 'false');
    reveal.setAttribute('aria-label', show ? '隐藏口令' : '显示口令');
    input.focus({ preventScroll: true });
  });

  input.addEventListener('input', function () {
    if (message.textContent) setMessage('');
    field.classList.remove('has-error');
  });
  function capsState(e) {
    var on = false;
    try { on = !!(e.getModifierState && e.getModifierState('CapsLock')); } catch (_) {}
    caps.hidden = !on;
  }
  input.addEventListener('keyup', capsState);
  input.addEventListener('keydown', function (e) { capsState(e); if (e.key === 'Enter' && busy) e.preventDefault(); });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (busy) return;
    var password = input.value;
    if (!password) { setMessage('请先输入访问口令'); flagError(); input.focus(); return; }
    setBusy(true); setMessage('');
    try {
      var res = await fetch('/api/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: password }), cache: 'no-store',
      });
      var data = null;
      try { data = await res.json(); } catch (_) {}
      if (res.ok && data && data.ok) {
        setMessage('验证通过，正在打开工作台…', 'ok');
        label.textContent = '已通过验证';
        submit.classList.remove('busy');
        input.value = '';
        window.location.replace('/');
        return;
      }
      setBusy(false);
      if (res.status === 429) {
        var wait = data && data.retryAfter ? data.retryAfter : 60;
        setMessage('尝试次数过多，请在 ' + (wait >= 60 ? Math.ceil(wait / 60) + ' 分钟' : wait + ' 秒') + '后再试。');
      } else if (res.status === 401) {
        setMessage('口令不正确，请再检查一下。');
      } else {
        setMessage('暂时无法验证，请稍后重试。');
      }
      flagError(); input.select();
    } catch (_) {
      setBusy(false);
      setMessage('连接不上服务，请确认 Mac 上的 Claude Desk 正在运行。');
      flagError();
    }
  });

  // Returning with a valid cookie skips the form entirely.
  fetch('/api/session', { cache: 'no-store', method: 'GET' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) { if (d && d.authed) window.location.replace('/'); }).catch(function () {});
})();
