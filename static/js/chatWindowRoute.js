// A popped-out chat window (electron/chat-windows.js): /chats/<id>?window=chat, or the older /?window=chat&session=<id>.
export function parseChatWindow(search, pathname = '/') {
  const params = new URLSearchParams(search);
  if (params.get('window') !== 'chat') return null;
  const id = pathname === '/' ? params.get('session') : /^\/chats\/([a-f0-9]{12})$/.exec(pathname)?.[1];
  return /^[a-f0-9]{12}$/.test(id || '') ? { sessionId: id } : null;
}
