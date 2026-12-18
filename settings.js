/* MontClip's settings in Cindy's plugin page (ghost.json settingsHtml). One switch: whether a preview sample may be
   stored with Cindy for the phone. It talks to the logic page on the desktop channel "montclip" — a channel the phone
   page is not given (ghost.json mobile.channels) — and the answer is kept by the worker, not in /kv, which a phone
   page can write. */
(() => {
  const box = document.getElementById('phonePreview'), status = document.getElementById('status');
  const channel = new BroadcastChannel('montclip');
  const say = (text, error) => { status.textContent = text; status.className = error ? 'status error' : 'status'; };
  function ask(extra) {
    const reqId = 'mobile-preview-setting-' + Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      const done = (m) => { channel.removeEventListener('message', onMsg); clearInterval(again); clearTimeout(late); resolve(m); };
      const onMsg = (e) => { const m = e.data || {}; if (m.reqId === reqId && m.answer) done(m); };
      channel.addEventListener('message', onMsg);
      const send = () => channel.postMessage(Object.assign({ reqId, type: 'mobile-preview-setting' }, extra || {}));
      const again = setInterval(send, 2000), late = setTimeout(() => done({ error: 'no answer' }), 30000);
      send();
    });
  }
  const show = (a) => {
    if (!a || a.error || typeof a.on !== 'boolean') { say('没能读到这个设置。关掉这一页再打开试一次。', true); return false; }
    box.checked = a.on; box.disabled = false;
    say(a.on ? '已打开。' : a.released ? '已关闭，删除了 ' + a.released + ' 份存下的小样。' : '已关闭。');
    return true;
  };
  box.addEventListener('change', async () => {
    const want = box.checked;
    box.disabled = true; say('正在保存…');
    if (!show(await ask({ on: want }))) { box.checked = !want; box.disabled = false; }
  });
  ask().then(show);
})();
