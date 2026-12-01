// This classic script runs on the storefront, outside Mango's application bundle.
// The route calls it with the validated dismissal period.
export const signupPopupScript = String.raw`
((dismissDays) => {
  const script = document.currentScript;
  const mango = new URL(script.src).origin;
  const storageKey = 'mango:newsletter-popup:' + mango;
  const submittedKey = storageKey + ':submitted';
  const dismissedKey = storageKey + ':dismissed-until';
  const read = (key) => {
    try { return window.localStorage.getItem(key); } catch { return null; }
  };
  const remember = (key, value) => {
    try { window.localStorage.setItem(key, value); } catch { /* Storage is optional. */ }
  };
  const hidden = () => read(submittedKey) || Number(read(dismissedKey)) > Date.now();
  const desktop = window.matchMedia('(any-hover: hover) and (any-pointer: fine)');
  if (!desktop.matches || hidden() || typeof HTMLDialogElement === 'undefined') return;

  const exit = (event) => {
    if (!event.isTrusted || event.pointerType !== 'mouse' || event.relatedTarget || event.clientY > 0) return;
    document.removeEventListener('pointerout', exit);
    if (hidden() || document.querySelector('dialog[data-mango-signup-popup]')) return;

    let previousFocus;
    const dialog = document.createElement('dialog');
    dialog.setAttribute('data-mango-signup-popup', '');
    dialog.setAttribute('aria-label', 'Newsletter signup');
    Object.assign(dialog.style, {
      boxSizing: 'border-box', position: 'fixed', inset: '0', margin: 'auto',
      width: 'min(38rem, calc(100vw - 2rem))', maxWidth: 'none', maxHeight: 'calc(100dvh - 2rem)',
      padding: '0', border: '1px solid #897a65', borderRadius: '0.75rem',
      color: '#292117', background: '#fff9ec', overflow: 'hidden',
    });

    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.autofocus = true;
    Object.assign(close.style, {
      display: 'block', margin: '0.5rem 0.75rem 0.5rem auto', padding: '0.5rem 0.75rem',
      background: '#fff9ec', color: '#292117', border: '1px solid currentColor',
      borderRadius: '0.375rem', font: 'inherit', cursor: 'pointer',
    });

    const frame = document.createElement('iframe');
    frame.title = 'Newsletter consent form';
    frame.referrerPolicy = 'no-referrer';
    const url = new URL('/subscribe', mango);
    url.searchParams.set('popup', window.location.origin);
    frame.src = url.href;
    Object.assign(frame.style, {
      display: 'block', width: '100%', height: 'min(39rem, calc(100dvh - 6rem))', border: '0',
    });

    const end = document.createElement('span');
    end.tabIndex = 0;
    Object.assign(end.style, {position: 'absolute', width: '1px', height: '1px', overflow: 'hidden'});
    end.addEventListener('focus', () => close.focus());
    close.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !event.shiftKey) return;
      event.preventDefault();
      frame.contentWindow.postMessage('mango:signup-popup:focus-last', mango);
    });
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (!read(submittedKey)) remember(dismissedKey, String(Date.now() + dismissDays * 86400000));
      dispose();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    });
    const receive = (event) => {
      if (event.origin !== mango || event.source !== frame.contentWindow) return;
      if (event.data === 'mango:signup-popup:ready' && !dialog.open) {
        if (hidden()) { dispose(); return; }
        window.clearTimeout(timeout);
        previousFocus = document.activeElement;
        dialog.showModal();
      } else if (dialog.open && event.data === 'mango:signup-popup:escape') {
        dialog.close();
      } else if (dialog.open && event.data === 'mango:signup-popup:submitted') {
        remember(submittedKey, '1');
      }
    };
    const dispose = () => {
      window.clearTimeout(timeout);
      window.removeEventListener('message', receive);
      dialog.remove();
    };
    const timeout = window.setTimeout(dispose, 15000);
    window.addEventListener('message', receive);
    dialog.append(close, frame, end);
    document.body.append(dialog);
  };
  document.addEventListener('pointerout', exit);
})
`;
